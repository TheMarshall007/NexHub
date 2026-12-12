import { execFile as execFileCallback } from "node:child_process";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { GameAdapter } from "./game-adapter.js";
import type { ServerConfig } from "../domain/server.js";
import { SteamServerQuery } from "./steam-query.js";

const execFile = promisify(execFileCallback);
const onlineMarkers = ["HostOnline", "Host_Online"];

export function hasEnshroudedOnlineMarker(log: string): boolean {
  return onlineMarkers.some((marker) => log.includes(marker));
}

export function windowsConsoleSignalScript(pid: number): string {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error("Invalid server PID");
  return `$ErrorActionPreference='Stop'; Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class ServerDockConsoleSignal {
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GenerateConsoleCtrlEvent(uint type, uint group);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool FreeConsole();
}
'@; [void][ServerDockConsoleSignal]::FreeConsole(); if (-not [ServerDockConsoleSignal]::AttachConsole(${pid})) { throw 'AttachConsole failed' }; [void][ServerDockConsoleSignal]::SetConsoleCtrlHandler([IntPtr]::Zero,$true); try { if (-not [ServerDockConsoleSignal]::GenerateConsoleCtrlEvent(1,0)) { throw 'GenerateConsoleCtrlEvent failed' } } finally { [void][ServerDockConsoleSignal]::FreeConsole() }`;
}

export class EnshroudedAdapter implements GameAdapter {
  readonly type = "enshrouded";
  private readonly startedAt = new Map<string, number>();
  constructor(private readonly query = new SteamServerQuery()) {}
  noteStarted(server: ServerConfig): void {
    this.startedAt.set(server.id, Date.now());
  }

  capabilitiesFor(server: ServerConfig) {
    const canStop = process.platform === "win32";
    const hasQuery = server.gamePort !== undefined;
    return {
      playerList: hasQuery,
      playerCount: hasQuery,
      gracefulShutdown: canStop,
      readinessProbe: hasQuery || Boolean(server.logDirectory),
      rcon: false,
    } as const;
  }

  async checkReadiness(server: ServerConfig) {
    if (server.gamePort !== undefined) {
      try {
        const info = await this.query.info(server.host, server.gamePort);
        if (info.name) return { ready: true, source: "udp" as const };
      } catch {
        /* logs provide a complementary readiness signal */
      }
    }
    const logPath = await this.latestLog(server);
    if (logPath) {
      try {
        const contents = await readFile(logPath, "utf8");
        const started = this.startedAt.get(server.id) ?? Date.now();
        const metadata = await (await import("node:fs/promises")).stat(logPath);
        if (metadata.mtimeMs >= started && hasEnshroudedOnlineMarker(contents))
          return { ready: true, source: "log" as const };
      } catch {
        /* missing or inaccessible log is not readiness */
      }
    }
    return {
      ready: false,
      source: "unknown" as const,
      detail: "A2S_INFO e os marcadores oficiais HostOnline/Host_Online ainda não confirmaram a inicialização.",
    };
  }

  async getPlayers(server: ServerConfig): Promise<string[] | null> {
    if (server.gamePort === undefined) return null;
    try {
      const players = await this.query.players(server.host, server.gamePort);
      return players.map((player) => player.name.trim() || "Nome não informado pelo servidor");
    } catch {
      return null;
    }
  }

  async getPlayerCount(server: ServerConfig): Promise<number | null> {
    if (server.gamePort === undefined) return null;
    try {
      return (await this.query.info(server.host, server.gamePort)).players;
    } catch {
      return null;
    }
  }

  async shutdown(_server: ServerConfig, pid?: number): Promise<boolean> {
    if (process.platform !== "win32" || !pid || !Number.isInteger(pid)) return false;
    // CTRL_BREAK_EVENT targets the server's attached console group. Node's SIGINT on
    // Windows maps to abrupt termination, so it is intentionally not used.
    try {
      await execFile(
        "powershell.exe",
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", windowsConsoleSignalScript(pid)],
        { timeout: 5000, windowsHide: true },
      );
      return true;
    } catch {
      return false;
    }
  }

  private async latestLog(server: ServerConfig): Promise<string | undefined> {
    if (!server.logDirectory) return undefined;
    const root = path.resolve(server.workingDirectory, server.logDirectory);
    try {
      const entries = await readdir(root, { withFileTypes: true });
      const candidates = await Promise.all(
        entries
          .filter((e) => e.isFile() && /\.(log|txt)$/i.test(e.name))
          .map(async (e) => {
            const file = path.join(root, e.name);
            return { file, mtime: (await stat(file)).mtimeMs };
          }),
      );
      const sorted = candidates.filter((item) => item.mtime >= (this.startedAt.get(server.id) ?? Date.now()));
      return sorted.sort((a, b) => b.mtime - a.mtime)[0]?.file;
    } catch {
      return undefined;
    }
  }
}
