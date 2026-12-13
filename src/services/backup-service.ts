import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { ServerRepository, ServerBackupRecord } from "../db/server-repository.js";
import { resolveAuthorizedPath } from "../security/paths.js";

const MINIMUM_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MAX_BACKUPS_PER_PROFILE = 2;
const ZIP_SCRIPT =
  "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory($env:NEXHOST_SAVE_SOURCE, $env:NEXHOST_ARCHIVE_PATH, [System.IO.Compression.CompressionLevel]::Optimal, $false)";

export interface CreatedServerBackup {
  backup: ServerBackupRecord;
  removedOlderBackups: number;
  retentionWarning?: string;
}

export interface BackupServiceOptions {
  dataDirectory: string;
  allowedRoots: readonly string[] | (() => readonly string[]);
  createArchive?: (sourceDirectory: string, archivePath: string) => Promise<void>;
  now?: () => Date;
}

export class BackupService {
  private readonly dataDirectory: string;
  private readonly allowedRoots: readonly string[] | (() => readonly string[]);
  private readonly createArchive: (sourceDirectory: string, archivePath: string) => Promise<void>;
  private readonly now: () => Date;

  constructor(
    private readonly repository: ServerRepository,
    options: BackupServiceOptions,
  ) {
    this.dataDirectory = path.resolve(options.dataDirectory);
    this.allowedRoots = options.allowedRoots;
    this.createArchive = options.createArchive ?? createPowerShellZip;
    this.now = options.now ?? (() => new Date());
  }

  async create(serverId: string, profileId: string, actorId: string): Promise<CreatedServerBackup> {
    const server = this.repository.get(serverId);
    if (!server || !server.enabled) throw new Error("Servidor não encontrado ou desabilitado.");
    if (server.state !== "OFFLINE" || this.repository.getManagedProcess(serverId)) {
      throw new Error("O backup só pode ser criado quando o servidor estiver confirmado OFFLINE.");
    }
    const profile = server.profiles.find((item) => item.id === profileId);
    if (!profile) throw new Error("O mundo selecionado não pertence a este servidor.");
    if (!profile.saveDirectory) {
      throw new Error(`O mundo “${profile.name}” não tem um diretório de save configurado.`);
    }
    const roots = typeof this.allowedRoots === "function" ? this.allowedRoots() : this.allowedRoots;
    const sourceDirectory = await resolveAuthorizedPath(profile.saveDirectory, roots, "directory");
    const fileCount = await assertSafeSaveTree(sourceDirectory);
    if (fileCount === 0) throw new Error(`O diretório de save de “${profile.name}” está vazio; nada foi arquivado.`);

    const previous = this.repository.listBackups(profile.id)[0];
    const now = this.now();
    if (previous) {
      const remaining = MINIMUM_INTERVAL_MS - (now.getTime() - Date.parse(previous.createdAt));
      if (remaining > 0) {
        const hours = Math.ceil(remaining / (60 * 60 * 1000));
        throw new Error(`Este mundo já recebeu backup recentemente. Tente novamente em aproximadamente ${hours} hora(s).`);
      }
    }

    const backupId = randomUUID();
    const folder = path.join(this.dataDirectory, "backups", "servers", server.id, profile.id);
    const resolvedFolder = path.resolve(folder);
    if (!isWithin(this.dataDirectory, resolvedFolder)) throw new Error("O destino do backup saiu da pasta de dados do NexHost.");
    await mkdir(resolvedFolder, { recursive: true });
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    const label = profile.name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 36) || "mundo";
    const filename = `${stamp}-${label}-${backupId.slice(0, 8)}.zip`;
    const archivePath = path.join(resolvedFolder, filename);
    const temporaryPath = path.join(resolvedFolder, `.pending-${backupId}.zip`);
    let committedPath: string | undefined;
    let persisted = false;
    let auditWarning: string | undefined;
    try {
      await this.createArchive(sourceDirectory, temporaryPath);
      const details = await inspectZip(temporaryPath);
      await rename(temporaryPath, archivePath);
      committedPath = archivePath;
      const backup: ServerBackupRecord = {
        id: backupId,
        serverId,
        profileId,
        archivePath,
        createdAt: now.toISOString(),
        sizeBytes: details.sizeBytes,
        sha256: details.sha256,
      };
      this.repository.addBackup(backup);
      persisted = true;
      try {
        this.repository.audit("server.backup.created", serverId, actorId, {
          profileId,
          backupId,
          sizeBytes: details.sizeBytes,
        });
      } catch {
        auditWarning = "O backup foi salvo, mas não foi possível registrar o evento de auditoria.";
      }
      const retention = await this.prune(profile.id);
      return {
        backup,
        removedOlderBackups: retention.removed,
        ...([auditWarning, retention.warning].filter(Boolean).length
          ? { retentionWarning: [auditWarning, retention.warning].filter(Boolean).join(" ") }
          : {}),
      };
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      if (committedPath && !persisted) await rm(committedPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  private async prune(profileId: string): Promise<{ removed: number; warning?: string }> {
    const backups = this.repository.listBackups(profileId);
    const expired = backups.slice(MAX_BACKUPS_PER_PROFILE);
    let removed = 0;
    for (const backup of expired) {
      try {
        await rm(backup.archivePath, { force: true });
        this.repository.deleteBackup(backup.id);
        removed += 1;
      } catch (error) {
        return {
          removed,
          warning: `O novo backup foi criado, mas não foi possível remover uma cópia antiga: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    return { removed };
  }
}

async function createPowerShellZip(sourceDirectory: string, archivePath: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", ZIP_SCRIPT],
      {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "ignore", "pipe"],
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(([name]) =>
              ["PATH", "PATHEXT", "COMSPEC", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA"].includes(
                name.toUpperCase(),
              ),
            ),
          ),
          NEXHOST_SAVE_SOURCE: sourceDirectory,
          NEXHOST_ARCHIVE_PATH: archivePath,
        },
      },
    );
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4000);
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`PowerShell não criou o ZIP (código ${String(code)}): ${stderr.trim() || "falha sem detalhes"}`));
    });
  });
}

async function assertSafeSaveTree(directory: string): Promise<number> {
  let files = 0;
  async function visit(current: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const target = path.resolve(current, entry.name);
      if (!isWithin(directory, target)) throw new Error("O save contém um caminho que sai do diretório selecionado.");
      if (entry.isSymbolicLink()) throw new Error("O save contém link simbólico; backup bloqueado por segurança.");
      if (entry.isDirectory()) await visit(target);
      else if (entry.isFile()) files += 1;
      else throw new Error("O save contém um tipo de arquivo não suportado para backup.");
    }
  }
  await visit(directory);
  return files;
}

function isWithin(parent: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

async function inspectZip(filename: string): Promise<{ sizeBytes: number; sha256: string }> {
  const metadata = await stat(filename);
  if (!metadata.isFile() || metadata.size <= 22) throw new Error("O ZIP criado está vazio ou incompleto.");
  const handle = await open(filename, "r");
  try {
    const signature = Buffer.alloc(4);
    const { bytesRead } = await handle.read(signature, 0, signature.length, 0);
    if (bytesRead !== 4 || signature[0] !== 0x50 || signature[1] !== 0x4b || signature[2] !== 0x03 || signature[3] !== 0x04)
      throw new Error("O arquivo criado não tem uma assinatura ZIP válida.");
  } finally {
    await handle.close();
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk as Buffer);
  return { sizeBytes: metadata.size, sha256: hash.digest("hex") };
}
