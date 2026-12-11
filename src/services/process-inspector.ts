import { execFile as execFileCallback } from "node:child_process";
import { readFile, readdir, readlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ServerConfig } from "../domain/server.js";

const execFile = promisify(execFileCallback);

export interface ProcessIdentity {
  pid: number;
  executablePath: string | null;
  commandLine: string;
  workingDirectory: string | null;
}

export type ProcessInspector = () => Promise<ProcessIdentity[]>;

async function listWindowsProcesses(): Promise<ProcessIdentity[]> {
  const script =
    "$ErrorActionPreference='Stop'; $items=@(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop | Select-Object ProcessId,ExecutablePath,CommandLine); ConvertTo-Json -InputObject $items -Compress";
  let stdout: string;
  try {
    ({ stdout } = await execFile("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      timeout: 5000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      encoding: "utf8",
    }));
  } catch {
    const fallback =
      "$ErrorActionPreference='Stop'; $items=@(Get-Process -ErrorAction Stop | Select-Object Id,ProcessName,Path); ConvertTo-Json -InputObject $items -Compress";
    const result = await execFile(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", fallback],
      { timeout: 5000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, encoding: "utf8" },
    );
    const parsed: unknown = JSON.parse(result.stdout || "[]");
    const rows = Array.isArray(parsed) ? parsed : parsed === null ? [] : [parsed];
    return rows.flatMap((row) => {
      if (typeof row !== "object" || row === null) return [];
      const item = row as Record<string, unknown>;
      const pid = Number(item["Id"]);
      if (!Number.isInteger(pid)) return [];
      return [
        {
          pid,
          executablePath: typeof item["Path"] === "string" ? item["Path"] : null,
          commandLine: "",
          workingDirectory: null,
        },
      ];
    });
  }
  const parsed: unknown = JSON.parse(stdout || "[]");
  const rows = Array.isArray(parsed) ? parsed : parsed === null ? [] : [parsed];
  return rows.flatMap((row) => {
    if (typeof row !== "object" || row === null) return [];
    const item = row as Record<string, unknown>;
    const pid = Number(item["ProcessId"]);
    if (!Number.isInteger(pid)) return [];
    return [
      {
        pid,
        executablePath: typeof item["ExecutablePath"] === "string" ? item["ExecutablePath"] : null,
        commandLine: typeof item["CommandLine"] === "string" ? item["CommandLine"] : "",
        workingDirectory: null,
      },
    ];
  });
}

async function listProcFilesystem(): Promise<ProcessIdentity[]> {
  const entries = await readdir("/proc", { withFileTypes: true });
  return Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name))
      .map(async (entry) => {
        const pid = Number(entry.name);
        try {
          const [executablePath, cmdline, workingDirectory] = await Promise.all([
            readlink(`/proc/${pid}/exe`).catch(() => null),
            readFile(`/proc/${pid}/cmdline`).then((value) => value.toString("utf8").replaceAll("\0", " ").trim()),
            readlink(`/proc/${pid}/cwd`).catch(() => null),
          ]);
          return { pid, executablePath, commandLine: cmdline, workingDirectory };
        } catch {
          return undefined;
        }
      }),
  ).then((rows) => rows.filter((row): row is ProcessIdentity => row !== undefined));
}

export const inspectProcesses: ProcessInspector = async () => {
  if (process.platform === "win32") return listWindowsProcesses();
  if (process.platform === "linux") return listProcFilesystem();
  throw new Error(`A identificação de processos não está implementada para ${os.platform()}.`);
};

function normalized(value: string): string {
  return value.replaceAll('"', "").replaceAll("/", "\\").toLowerCase();
}

export function matchesConfiguredProcess(server: ServerConfig, processInfo: ProcessIdentity): boolean {
  const expectedPath = normalized(path.resolve(server.executablePath));
  const executablePath = processInfo.executablePath ? normalized(path.resolve(processInfo.executablePath)) : "";
  const commandLine = normalized(processInfo.commandLine);
  const script = /\.(cmd|bat|ps1)$/i.test(server.executablePath);
  const executableMatches = executablePath === expectedPath || commandLine.includes(expectedPath);
  if (!executableMatches) return false;
  if (script || server.args.length === 0) return true;
  return server.args.every((argument) => commandLine.includes(normalized(argument)));
}

export function couldBeConfiguredProcessWithoutCommandLine(
  server: ServerConfig,
  processInfo: ProcessIdentity,
): boolean {
  if (processInfo.commandLine) return false;
  const expectedPath = normalized(path.resolve(server.executablePath));
  const executablePath = processInfo.executablePath ? normalized(path.resolve(processInfo.executablePath)) : "";
  if (executablePath && executablePath === expectedPath) return server.args.length > 0;
  const processName = path.basename(executablePath).toLowerCase();
  if (/\.(cmd|bat)$/i.test(server.executablePath)) return processName === "cmd.exe";
  if (/\.ps1$/i.test(server.executablePath)) return ["powershell.exe", "pwsh.exe"].includes(processName);
  if (/\.jar$/i.test(server.executablePath)) return ["java.exe", "javaw.exe"].includes(processName);
  return false;
}

export function findConfiguredProcesses(
  server: ServerConfig,
  processes: readonly ProcessIdentity[],
): ProcessIdentity[] {
  return processes.filter((processInfo) => matchesConfiguredProcess(server, processInfo));
}
