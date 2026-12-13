import { execFile as execFileCallback } from "node:child_process";
import { open, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { GameAdapter } from "./game-adapter.js";
import type { ServerConfig } from "../domain/server.js";
import { SteamServerQuery } from "./steam-query.js";

const execFile = promisify(execFileCallback);
const onlineMarkers = ["HostOnline", "Host_Online"];
const playerLogTailBytes = 2 * 1024 * 1024;
const nonPlayerLogNames = new Set([
  "Reserve",
  "WaitForJoin",
  "HostOnline",
  "Host_Online",
  "Lobby",
  "LoadingWorld",
  "Playing",
  "Login",
  "Session",
]);

function isEnshroudedPlayerName(name: string): boolean {
  return Boolean(name.trim()) && !/^\d+(?:\(\d+\))?$/.test(name) && !nonPlayerLogNames.has(name);
}

export function parseEnshroudedPlayerNames(log: string): string[] {
  let roster: string[] = [];
  let savingRoster: string[] | undefined;

  for (const line of log.split(/\r?\n/)) {
    if (line.includes("[server] Start Saving")) {
      savingRoster = [];
      continue;
    }

    const savedName = line.match(/Sending Character Savegame '([^']+)'/i)?.[1]?.trim();
    if (savedName && isEnshroudedPlayerName(savedName)) {
      if (savingRoster) savingRoster.push(savedName);
      else if (!roster.includes(savedName)) roster.push(savedName);
      continue;
    }

    if (savingRoster && line.includes("[server] Saved")) {
      roster = [...new Set(savingRoster)];
      savingRoster = undefined;
      continue;
    }

    const joined = line.match(/Player '([^']+)' logged in(?: with Permissions:)?/i)?.[1]?.trim();
    if (joined && isEnshroudedPlayerName(joined)) {
      roster = roster.filter((name) => name !== joined);
      roster.push(joined);
      continue;
    }

    const left = line.match(/Remove (?:Entity for )?Player '([^']+)'/i)?.[1]?.trim();
    if (left) roster = roster.filter((name) => name !== left);
  }

  return roster;
}

function mergeEnshroudedPlayerNames(
  queried: Array<{ name: string; durationSeconds: number }>,
  loggedNames: string[],
): string[] {
  const names = queried.map((player) => {
    const name = player.name.trim();
    return isEnshroudedPlayerName(name) ? name : "";
  });
  const used = new Set(names.filter(Boolean));
  const available = loggedNames.filter((name) => !used.has(name));
  const missingIndexes = names
    .map((name, index) => (name ? -1 : index))
    .filter((index) => index >= 0)
    .sort((a, b) => queried[b]!.durationSeconds - queried[a]!.durationSeconds);

  for (const index of missingIndexes) {
    const loggedName = available.shift();
    if (loggedName) names[index] = loggedName;
  }

  return names.map((name) => name || "Nome não informado pelo servidor");
}

export function hasEnshroudedOnlineMarker(log: string): boolean {
  return onlineMarkers.some((marker) => log.includes(marker));
}

export function windowsConsoleSignalScript(pid: number): string {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error("Invalid server PID");
  return `$ErrorActionPreference='Stop'; Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class ServerDockConsoleSignal {
  public delegate bool HandlerRoutine(uint type);
  public static bool IgnoreConsoleSignal(uint type) { return true; }
  public static HandlerRoutine IgnoreHandler = IgnoreConsoleSignal;
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool SetConsoleCtrlHandler(HandlerRoutine handler, bool add);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GenerateConsoleCtrlEvent(uint type, uint group);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool FreeConsole();
}
'@; [void][ServerDockConsoleSignal]::FreeConsole(); if (-not [ServerDockConsoleSignal]::AttachConsole(${pid})) { throw ('AttachConsole failed: ' + [Runtime.InteropServices.Marshal]::GetLastWin32Error()) }; $handler = [ServerDockConsoleSignal]::IgnoreHandler; [void][ServerDockConsoleSignal]::SetConsoleCtrlHandler($handler,$true); try { if (-not [ServerDockConsoleSignal]::GenerateConsoleCtrlEvent(1,0)) { throw ('GenerateConsoleCtrlEvent failed: ' + [Runtime.InteropServices.Marshal]::GetLastWin32Error()) }; Start-Sleep -Milliseconds 200 } finally { [void][ServerDockConsoleSignal]::SetConsoleCtrlHandler($handler,$false); [void][ServerDockConsoleSignal]::FreeConsole() }`;
}

export function windowsConsoleLaunchCommand(executable: string, args: string[]) {
  const quote = (argument: string) => {
    if (/["&|<>^%!\r\n]/.test(argument))
      throw new Error("O comando Enshrouded contém caracteres que não podem ser passados com segurança ao cmd.exe.");
    return '"' + argument + '"';
  };
  const command = 'start "" /wait /min ' + [executable, ...args].map(quote).join(" ");
  return {
    file: process.env["ComSpec"] ?? "cmd.exe",
    args: ["/d", "/s", "/c", command],
    verbatim: true,
  };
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
      const logPath = await this.latestLog(server, true);
      const loggedNames = logPath ? await this.readPlayerNames(logPath) : [];
      return mergeEnshroudedPlayerNames(players, loggedNames);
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
    // Enshrouded handles CTRL_BREAK_EVENT as a graceful shutdown. Its dedicated
    // console is attached, and the helper consumes its own broadcast event.
    try {
      await execFile(
        "powershell.exe",
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", windowsConsoleSignalScript(pid)],
        { timeout: 5000, windowsHide: true },
      );
      return true;
    } catch (error) {
      const details =
        error && typeof error === "object" && "stderr" in error && typeof error.stderr === "string"
          ? error.stderr.trim()
          : error instanceof Error
            ? error.message
            : String(error);
      throw new Error(
        details
          ? `Falha ao enviar CTRL+BREAK ao processo ${pid}: ${details}`
          : `Falha ao enviar CTRL+BREAK ao processo ${pid}.`,
      );
    }
  }

  private async latestLog(server: ServerConfig, includeExistingLog = false): Promise<string | undefined> {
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
      const sorted = includeExistingLog
        ? candidates
        : candidates.filter((item) => item.mtime >= (this.startedAt.get(server.id) ?? Date.now()));
      return sorted.sort((a, b) => b.mtime - a.mtime)[0]?.file;
    } catch {
      return undefined;
    }
  }

  private async readPlayerNames(logPath: string): Promise<string[]> {
    let file;
    try {
      file = await open(logPath, "r");
      const { size } = await file.stat();
      const length = Math.min(size, playerLogTailBytes);
      const buffer = Buffer.alloc(length);
      await file.read(buffer, 0, length, size - length);
      return parseEnshroudedPlayerNames(buffer.toString("utf8"));
    } catch {
      return [];
    } finally {
      await file?.close().catch(() => undefined);
    }
  }
}
