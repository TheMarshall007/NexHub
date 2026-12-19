import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { ServerBackupRecord, ServerBackupSummary, ServerRepository } from "../db/server-repository.js";
import { resolveAuthorizedPath } from "../security/paths.js";
import { createZipArchive, extractZipArchive, type ArchiveProgress } from "./backup-archive.js";
import { config } from "../config.js";
import { isDevelopmentFixture } from "./development-fixtures.js";

export const DEFAULT_BACKUP_POLICY = { maxBackups: 2, intervalHours: 6 } as const;
export interface BackupPolicy {
  maxBackups: number;
  intervalHours: number;
}
export interface BackupProfileState extends BackupPolicy {
  profileId: string;
  cooldownRemainingMs: number;
  cooldownBypassAvailable: boolean;
}

export type BackupOperationStage =
  "preparing" | "compressing" | "validating" | "retaining" | "extracting" | "preserving" | "installing";

export interface BackupProgress {
  operationId: string;
  actorId: string;
  serverId: string;
  profileId: string;
  profileName: string;
  action: "backup" | "restore";
  state: "running" | "complete" | "failed";
  stage: BackupOperationStage;
  percent: number;
  filesCompleted: number;
  totalFiles: number;
  bytesCompleted: number;
  totalBytes: number;
  startedAt: string;
  updatedAt: string;
  message?: string;
}

export interface CreatedServerBackup {
  backup: ServerBackupRecord;
  removedOlderBackups: number;
  retentionWarning?: string;
}

export interface RestoredServerBackup {
  backup: ServerBackupSummary;
  safetyBackup?: ServerBackupSummary;
  removedOlderBackups: number;
  warning?: string;
}

export interface BackupServiceOptions {
  dataDirectory: string;
  allowedRoots: readonly string[] | (() => readonly string[]);
  createArchive?: (
    sourceDirectory: string,
    archivePath: string,
    onProgress?: (progress: ArchiveProgress) => void,
  ) => Promise<void>;
  extractArchive?: (
    archivePath: string,
    destinationDirectory: string,
    onProgress?: (progress: ArchiveProgress) => void,
  ) => Promise<void>;
  now?: () => Date;
}

type BackupProgressListener = (progress: BackupProgress) => void;
type ArchiveOptions = {
  kind: "manual" | "restore-safety";
  displayName?: string | null;
  checkCooldown: boolean;
  prune: boolean;
  protectedBackupIds?: readonly string[];
  progressRange?: { start: number; end: number; stage: BackupOperationStage; message: string };
  onProgress?: (progress: BackupProgress) => void;
};

export class BackupService {
  private readonly dataDirectory: string;
  private readonly allowedRoots: readonly string[] | (() => readonly string[]);
  private readonly createArchive: NonNullable<BackupServiceOptions["createArchive"]>;
  private readonly extractArchive: NonNullable<BackupServiceOptions["extractArchive"]>;
  private readonly now: () => Date;
  private readonly progress = new Map<string, BackupProgress>();
  private readonly progressListeners = new Set<BackupProgressListener>();

  constructor(
    private readonly repository: ServerRepository,
    options: BackupServiceOptions,
  ) {
    this.dataDirectory = path.resolve(options.dataDirectory);
    this.allowedRoots = options.allowedRoots;
    this.createArchive = options.createArchive ?? createZipArchive;
    this.extractArchive = options.extractArchive ?? extractZipArchive;
    this.now = options.now ?? (() => new Date());
  }

  subscribe(listener: BackupProgressListener): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  listProgress(): BackupProgress[] {
    return [...this.progress.values()].filter((item) => item.state === "running");
  }

  getProgress(serverId: string): BackupProgress | undefined {
    const active = this.progress.get(serverId);
    return active?.state === "running" ? { ...active } : undefined;
  }

  list(serverId: string, profileId?: string): ServerBackupSummary[] {
    return this.repository.listServerBackups(serverId, profileId).map((item) => ({
      id: item.id,
      serverId: item.serverId,
      profileId: item.profileId,
      profileName: item.profileName,
      createdAt: item.createdAt,
      sizeBytes: item.sizeBytes,
      sha256: item.sha256,
      kind: item.kind ?? "manual",
      displayName: item.displayName ?? null,
      pinned: item.pinned ?? false,
    }));
  }

  listProfileStates(serverId: string): BackupProfileState[] {
    const server = this.repository.get(serverId);
    if (!server) return [];
    return server.profiles.map((profile) => {
      const policy = this.getPolicy(profile.id);
      const previous = this.repository.listBackups(profile.id).find((item) => item.kind !== "restore-safety");
      const remaining =
        previous && policy.intervalHours > 0
          ? Math.max(0, policy.intervalHours * 60 * 60 * 1000 - (this.now().getTime() - Date.parse(previous.createdAt)))
          : 0;
      return {
        profileId: profile.id,
        ...policy,
        cooldownRemainingMs: remaining,
        cooldownBypassAvailable: this.repository.getSetting<boolean>(this.bypassKey(profile.id)) ?? false,
      };
    });
  }

  setPolicy(profileId: string, policy: BackupPolicy): BackupProfileState {
    if (!Number.isInteger(policy.maxBackups) || policy.maxBackups < 2 || policy.maxBackups > 50)
      throw new Error("A quantidade deve ficar entre 2 e 50 backups.");
    if (!Number.isInteger(policy.intervalHours) || policy.intervalHours < 0 || policy.intervalHours > 168)
      throw new Error("O intervalo deve ficar entre 0 e 168 horas.");
    this.repository.setSetting(this.policyKey(profileId), policy);
    return this.listProfileStatesForProfile(profileId);
  }

  grantCooldownBypass(profileId: string): BackupProfileState {
    if (!this.repository.getSetting<boolean>(this.bypassKey(profileId)))
      this.repository.setSetting(this.bypassKey(profileId), true);
    return this.listProfileStatesForProfile(profileId);
  }

  private listProfileStatesForProfile(profileId: string): BackupProfileState {
    const profile = this.repository
      .list()
      .flatMap((server) => server.profiles)
      .find((item) => item.id === profileId);
    if (!profile) throw new Error("Mundo não encontrado.");
    const policy = this.getPolicy(profileId);
    const previous = this.repository.listBackups(profileId).find((item) => item.kind !== "restore-safety");
    const remaining =
      previous && policy.intervalHours > 0
        ? Math.max(0, policy.intervalHours * 60 * 60 * 1000 - (this.now().getTime() - Date.parse(previous.createdAt)))
        : 0;
    return {
      profileId,
      ...policy,
      cooldownRemainingMs: remaining,
      cooldownBypassAvailable: this.repository.getSetting<boolean>(this.bypassKey(profileId)) ?? false,
    };
  }

  private policyKey(profileId: string): string {
    return `backup-policy:${profileId}`;
  }
  private bypassKey(profileId: string): string {
    return `backup-cooldown-bypass:${profileId}`;
  }
  private getPolicy(profileId: string): BackupPolicy {
    const saved = this.repository.getSetting<BackupPolicy>(this.policyKey(profileId));
    return { ...DEFAULT_BACKUP_POLICY, ...(saved ?? {}) };
  }

  async create(
    serverId: string,
    profileId: string,
    actorId: string,
    onProgress?: (progress: BackupProgress) => void,
    displayName?: string | null,
  ): Promise<CreatedServerBackup> {
    const normalizedDisplayName = normalizeBackupDisplayName(displayName);
    const operation = this.begin(serverId, profileId, "backup", actorId, onProgress);
    try {
      const created = await this.createArchiveRecord(serverId, profileId, actorId, operation, {
        kind: "manual",
        displayName: normalizedDisplayName,
        checkCooldown: true,
        prune: true,
        ...(onProgress ? { onProgress } : {}),
      });
      this.finish(
        operation,
        "complete",
        created.retentionWarning ? `Backup concluído com aviso: ${created.retentionWarning}` : "Backup concluído.",
        onProgress,
      );
      return created;
    } catch (error) {
      this.finish(operation, "failed", error instanceof Error ? error.message : String(error), onProgress);
      throw error;
    }
  }

  async restore(
    serverId: string,
    backupId: string,
    actorId: string,
    onProgress?: (progress: BackupProgress) => void,
    createSafetyBackup = true,
  ): Promise<RestoredServerBackup> {
    const selected = this.repository.getBackup(backupId);
    if (!selected || selected.serverId !== serverId) throw new Error("Backup não encontrado para este servidor.");
    const server = this.requireOfflineServer(serverId);
    const profile = server.profiles.find((item) => item.id === selected.profileId);
    if (!profile) throw new Error("O mundo deste backup não pertence mais ao servidor.");
    if (!profile.saveDirectory) throw new Error(`O mundo “${profile.name}” não tem saveDirectory configurado.`);

    const operation = this.begin(serverId, profile.id, "restore", actorId, onProgress);
    let stageDirectory: string | undefined;
    let previousDirectory: string | undefined;
    let safetyBackup: ServerBackupRecord | undefined;
    let currentMoved = false;
    let restoreInstalled = false;
    let warning: string | undefined;
    try {
      this.update(operation, { stage: "preparing", percent: 1, message: "Validando a cópia e o destino…" }, onProgress);
      const roots = this.getAllowedRoots();
      const target = await resolveSaveTarget(profile.saveDirectory, roots);
      const archivePath = await this.resolveBackupArchive(selected);
      const archiveDetails = await inspectZip(archivePath);
      if (archiveDetails.sha256 !== selected.sha256 || archiveDetails.sizeBytes !== selected.sizeBytes) {
        throw new Error("A cópia foi alterada ou está incompleta; a restauração foi cancelada.");
      }
      const stagingId = randomUUID();
      stageDirectory = path.join(target.parentDirectory, `.nexhost-restore-${stagingId}-staging`);
      previousDirectory = path.join(target.parentDirectory, `.nexhost-restore-${stagingId}-previous`);
      await mkdir(stageDirectory, { recursive: false });

      this.update(
        operation,
        { stage: "extracting", percent: 3, message: "Validando e extraindo os arquivos…" },
        onProgress,
      );
      await this.extractArchive(archivePath, stageDirectory, (value) =>
        this.update(operation, mapArchiveProgress(value, 3, 55, "extracting", "Extraindo cópia"), onProgress),
      );
      const restoredTree = await inspectSaveTree(stageDirectory);
      if (restoredTree.files === 0) throw new Error("O backup não contém arquivos de save; nada foi restaurado.");

      const currentExists = await directoryExists(target.saveDirectory);
      if (currentExists && createSafetyBackup) {
        const currentTree = await inspectSaveTree(target.saveDirectory);
        if (currentTree.files === 0) throw new Error("O save atual está vazio; restauração cancelada por segurança.");
        this.update(
          operation,
          { stage: "preserving", percent: 58, message: "Criando cópia de segurança do save atual…" },
          onProgress,
        );
        const safety = await this.createArchiveRecord(serverId, profile.id, actorId, operation, {
          kind: "restore-safety",
          checkCooldown: false,
          prune: false,
          ...(onProgress ? { onProgress } : {}),
          progressRange: { start: 60, end: 88, stage: "preserving", message: "Preservando o save atual" },
        });
        safetyBackup = safety.backup;
      }

      this.update(
        operation,
        { stage: "installing", percent: 91, message: "Instalando o mundo escolhido…" },
        onProgress,
      );
      if (currentExists) {
        await rename(target.saveDirectory, previousDirectory);
        currentMoved = true;
      }
      try {
        await rename(stageDirectory, target.saveDirectory);
        stageDirectory = undefined;
        restoreInstalled = true;
      } catch (error) {
        if (currentMoved) {
          try {
            await rename(previousDirectory, target.saveDirectory);
            currentMoved = false;
          } catch {
            throw new Error("A instalação falhou; o save anterior foi preservado para recuperação.");
          }
        }
        throw new Error(
          `Não foi possível instalar o backup; o save anterior foi restaurado. ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      if (currentMoved) {
        try {
          await rm(previousDirectory, { recursive: true, force: true });
          currentMoved = false;
        } catch {
          warning = "O mundo foi restaurado, mas uma pasta temporária de recuperação não pôde ser removida.";
        }
      }
      const keep = [selected.id, ...(safetyBackup ? [safetyBackup.id] : [])];
      const retention = await this.prune(profile.id, keep);
      if (retention.warning) warning = [warning, retention.warning].filter(Boolean).join(" ");
      try {
        this.repository.setProfileRestoreOrigin(profile.id, {
          backupId: selected.id,
          backupName: selected.displayName || profile.name,
          backupCreatedAt: selected.createdAt,
          restoredAt: new Date().toISOString(),
        });
      } catch {
        warning = [warning, "O mundo foi restaurado, mas sua origem não pôde ser registrada."].filter(Boolean).join(" ");
      }
      try {
        this.repository.audit("server.backup.restored", serverId, actorId, {
          profileId: profile.id,
          backupId: selected.id,
          safetyBackupId: safetyBackup?.id ?? null,
          createSafetyBackup: Boolean(safetyBackup),
        });
      } catch {
        warning = [warning, "O mundo foi restaurado, mas o evento não pôde ser registrado na auditoria."]
          .filter(Boolean)
          .join(" ");
      }
      const completionMessage = warning ? `Restauração concluída com aviso: ${warning}` : "Restauração concluída.";
      this.update(operation, { stage: "installing", percent: 100, message: completionMessage }, onProgress);
      this.finish(operation, "complete", completionMessage, onProgress);
      const summaries = this.list(serverId);
      return {
        backup: summaries.find((item) => item.id === selected.id) ?? summaryOf(selected, profile.name),
        ...(safetyBackup
          ? {
              safetyBackup:
                summaries.find((item) => item.id === safetyBackup!.id) ?? summaryOf(safetyBackup, profile.name),
            }
          : {}),
        removedOlderBackups: retention.removed,
        ...(warning ? { warning } : {}),
      };
    } catch (error) {
      let recoveryWarning: string | undefined;
      if (currentMoved && !restoreInstalled && previousDirectory && !(await directoryExists(profile.saveDirectory))) {
        try {
          await rename(previousDirectory, profile.saveDirectory);
          currentMoved = false;
        } catch {
          recoveryWarning = "O save anterior continua preservado na pasta temporária de recuperação.";
        }
      }
      if (safetyBackup && !currentMoved) {
        const retention = await this.prune(profile.id, [selected.id, safetyBackup.id]);
        if (retention.warning) warning = retention.warning;
      }
      if (stageDirectory) await rm(stageDirectory, { recursive: true, force: true }).catch(() => undefined);
      const message = [error instanceof Error ? error.message : String(error), warning, recoveryWarning]
        .filter(Boolean)
        .join(" ");
      this.finish(operation, "failed", message, onProgress);
      throw new Error(message);
    }
  }

  rename(serverId: string, backupId: string, displayName: string | null, actorId: string): ServerBackupSummary {
    const backup = this.repository.getBackup(backupId);
    if (!backup || backup.serverId !== serverId) throw new Error("Backup não encontrado para este servidor.");
    const normalizedDisplayName = normalizeBackupDisplayName(displayName);
    this.repository.setBackupDisplayName(backupId, normalizedDisplayName);
    try {
      this.repository.audit("server.backup.renamed", serverId, actorId, {
        profileId: backup.profileId,
        backupId,
        previousDisplayName: backup.displayName ?? null,
        displayName: normalizedDisplayName,
      });
    } catch {
      // A alteração do nome não deve falhar porque a auditoria está temporariamente indisponível.
    }
    const renamed = this.repository.listServerBackups(serverId).find((item) => item.id === backupId);
    if (!renamed) throw new Error("Backup atualizado, mas não foi possível relê-lo.");
    return renamed;
  }

  pin(serverId: string, backupId: string, pinned: boolean, actorId: string): ServerBackupSummary {
    const backup = this.repository.getBackup(backupId);
    if (!backup || backup.serverId !== serverId) throw new Error("Backup não encontrado para este servidor.");
    this.repository.setBackupPinned(backupId, pinned);
    try {
      this.repository.audit(pinned ? "server.backup.pinned" : "server.backup.unpinned", serverId, actorId, {
        profileId: backup.profileId,
        backupId,
      });
    } catch {
      // Fixar ou liberar nÃ£o deve falhar se o registro de auditoria estiver indisponÃ­vel.
    }
    const updated = this.repository.listServerBackups(serverId).find((item) => item.id === backupId);
    if (!updated) throw new Error("Backup atualizado, mas não foi possível relê-lo.");
    return updated;
  }

  async delete(serverId: string, backupId: string, actorId: string): Promise<void> {
    if (this.getProgress(serverId)) throw new Error("Não é possível excluir enquanto há backup ou restauração em andamento.");
    const backup = this.repository.getBackup(backupId);
    if (!backup || backup.serverId !== serverId) throw new Error("Backup não encontrado para este servidor.");
    if (backup.pinned) throw new Error("Backup fixado não pode ser excluído. Destrave-o primeiro.");
    const archivePath = await this.resolveBackupArchive(backup);
    await rm(archivePath, { force: false });
    this.repository.deleteBackup(backupId);
    this.repository.audit("server.backup.deleted", serverId, actorId, {
      profileId: backup.profileId,
      backupId,
    });
  }

  private requireOfflineServer(serverId: string) {
    const server = this.repository.get(serverId);
    if (!server || !server.enabled) throw new Error("Servidor não encontrado ou desabilitado.");
    if (config.channel === "development" && !isDevelopmentFixture(server))
      throw new Error("O canal development só permite backup/restauração dos saves sintéticos incluídos no pacote.");
    if (server.state !== "OFFLINE" || this.repository.getManagedProcess(serverId)) {
      throw new Error("A operação só pode ser feita quando o servidor estiver confirmado OFFLINE.");
    }
    return server;
  }

  private getAllowedRoots(): readonly string[] {
    return typeof this.allowedRoots === "function" ? this.allowedRoots() : this.allowedRoots;
  }

  private async createArchiveRecord(
    serverId: string,
    profileId: string,
    actorId: string,
    operation: BackupProgress,
    options: ArchiveOptions,
  ): Promise<CreatedServerBackup> {
    const server = this.requireOfflineServer(serverId);
    const profile = server.profiles.find((item) => item.id === profileId);
    if (!profile) throw new Error("O mundo selecionado não pertence a este servidor.");
    if (!profile.saveDirectory) throw new Error(`O mundo “${profile.name}” não tem um diretório de save configurado.`);
    const sourceDirectory = await resolveAuthorizedPath(profile.saveDirectory, this.getAllowedRoots(), "directory");
    const tree = await inspectSaveTree(sourceDirectory, (files, bytes) =>
      this.update(
        operation,
        {
          stage: options.progressRange?.stage ?? "preparing",
          percent: 1,
          filesCompleted: files,
          bytesCompleted: bytes,
          message: "Conferindo os arquivos do save…",
        },
        options.onProgress,
      ),
    );
    if (tree.files === 0) throw new Error(`O diretório de save de “${profile.name}” está vazio; nada foi arquivado.`);

    const previous = this.repository.listBackups(profileId).find((item) => item.kind !== "restore-safety");
    const now = this.now();
    const policy = this.getPolicy(profileId);
    const bypassAvailable = this.repository.getSetting<boolean>(this.bypassKey(profileId)) ?? false;
    if (options.checkCooldown && previous && policy.intervalHours > 0 && !bypassAvailable) {
      const remaining = policy.intervalHours * 60 * 60 * 1000 - (now.getTime() - Date.parse(previous.createdAt));
      if (remaining > 0) {
        const hours = Math.ceil(remaining / (60 * 60 * 1000));
        throw new Error(
          `Este mundo já recebeu backup recentemente. Tente novamente em aproximadamente ${hours} hora(s).`,
        );
      }
    }

    const backupId = randomUUID();
    const folder = path.join(this.dataDirectory, "backups", "servers", server.id, profile.id);
    const resolvedFolder = path.resolve(folder);
    if (!isWithin(path.join(this.dataDirectory, "backups"), resolvedFolder))
      throw new Error("O destino do backup saiu da pasta de dados do NexHost.");
    await mkdir(resolvedFolder, { recursive: true });
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    const label =
      profile.name
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 36) || "mundo";
    const kindLabel = options.kind === "restore-safety" ? "seguranca-antes-restauracao-" : "";
    const archivePath = path.join(resolvedFolder, `${stamp}-${kindLabel}${label}-${backupId.slice(0, 8)}.zip`);
    const temporaryPath = path.join(resolvedFolder, `.pending-${backupId}.zip`);
    let committedPath: string | undefined;
    let persisted = false;
    let auditWarning: string | undefined;
    try {
      const progressRange = options.progressRange ?? {
        start: 5,
        end: 85,
        stage: "compressing" as const,
        message: "Compactando save",
      };
      this.update(
        operation,
        {
          stage: progressRange.stage,
          percent: progressRange.start,
          totalFiles: tree.files,
          totalBytes: tree.bytes,
          filesCompleted: 0,
          bytesCompleted: 0,
          message: progressRange.message,
        },
        options.onProgress,
      );
      await this.createArchive(sourceDirectory, temporaryPath, (value) =>
        this.update(
          operation,
          mapArchiveProgress(value, progressRange.start, progressRange.end, progressRange.stage, progressRange.message),
          options.onProgress,
        ),
      );
      this.update(
        operation,
        { stage: "validating", percent: options.progressRange ? 89 : 90, message: "Validando o arquivo criado…" },
        options.onProgress,
      );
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
        kind: options.kind,
        displayName: options.displayName ?? null,
      };
      this.repository.addBackup(backup);
      persisted = true;
      if (options.checkCooldown && bypassAvailable) this.repository.setSetting(this.bypassKey(profileId), false);
      try {
        this.repository.audit("server.backup.created", serverId, actorId, {
          profileId,
          backupId,
          kind: options.kind,
          sizeBytes: details.sizeBytes,
        });
      } catch {
        auditWarning = "O backup foi salvo, mas não foi possível registrar o evento de auditoria.";
      }
      const retention = options.prune
        ? await this.prune(profile.id, options.protectedBackupIds ?? [backupId])
        : { removed: 0 };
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

  private begin(
    serverId: string,
    profileId: string,
    action: BackupProgress["action"],
    actorId: string,
    onProgress?: (progress: BackupProgress) => void,
  ): BackupProgress {
    if (this.progress.get(serverId)?.state === "running")
      throw new Error("Já existe uma operação de backup ou restauração em andamento.");
    const server = this.repository.get(serverId);
    const profile = server?.profiles.find((item) => item.id === profileId);
    if (!profile) throw new Error("O mundo selecionado não pertence a este servidor.");
    const now = this.now().toISOString();
    const progress: BackupProgress = {
      operationId: randomUUID(),
      actorId,
      serverId,
      profileId,
      profileName: profile.name,
      action,
      state: "running",
      stage: "preparing",
      percent: 0,
      filesCompleted: 0,
      totalFiles: 0,
      bytesCompleted: 0,
      totalBytes: 0,
      startedAt: now,
      updatedAt: now,
    };
    this.progress.set(serverId, progress);
    this.notify(progress, onProgress);
    return progress;
  }

  private update(
    operation: BackupProgress,
    update: Partial<
      Pick<
        BackupProgress,
        "state" | "stage" | "percent" | "filesCompleted" | "totalFiles" | "bytesCompleted" | "totalBytes" | "message"
      >
    >,
    onProgress?: (progress: BackupProgress) => void,
  ): void {
    const progress = { ...operation, ...update, updatedAt: this.now().toISOString() };
    this.progress.set(operation.serverId, progress);
    Object.assign(operation, progress);
    this.notify(progress, onProgress);
  }

  private finish(
    operation: BackupProgress,
    state: "complete" | "failed",
    message: string,
    onProgress?: (progress: BackupProgress) => void,
  ): void {
    this.update(operation, { state, percent: state === "complete" ? 100 : operation.percent, message }, onProgress);
  }

  private notify(progress: BackupProgress, onProgress?: (progress: BackupProgress) => void): void {
    onProgress?.(progress);
    for (const listener of this.progressListeners) listener(progress);
  }

  private async prune(
    profileId: string,
    protectedIds: readonly string[] = [],
  ): Promise<{ removed: number; warning?: string }> {
    const backups = this.repository.listBackups(profileId);
    const maximum = this.getPolicy(profileId).maxBackups;
    const keep = new Set(backups.filter((backup) => backup.pinned).map((backup) => backup.id));
    const keepWithinLimit = new Set(protectedIds.filter((id) => !keep.has(id)).slice(0, maximum));
    for (const id of keepWithinLimit) keep.add(id);
    let retainedUnpinned = keepWithinLimit.size;
    for (const backup of backups) {
      if (backup.pinned || keep.has(backup.id)) continue;
      if (retainedUnpinned >= maximum) break;
      keep.add(backup.id);
      retainedUnpinned += 1;
    }
    const expired = backups.filter((backup) => !keep.has(backup.id));
    let removed = 0;
    for (const backup of expired) {
      try {
        await rm(backup.archivePath, { force: true });
        this.repository.deleteBackup(backup.id);
        removed += 1;
      } catch (error) {
        return {
          removed,
          warning: `A cópia nova foi criada, mas uma cópia antiga não pôde ser removida: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    return { removed };
  }

  private async resolveBackupArchive(backup: ServerBackupRecord): Promise<string> {
    const expectedFolder = path.resolve(this.dataDirectory, "backups", "servers", backup.serverId, backup.profileId);
    const resolved = await import("node:fs/promises").then(({ realpath }) => realpath(backup.archivePath));
    if (!isWithin(expectedFolder, resolved)) throw new Error("O arquivo de backup está fora da pasta esperada.");
    const info = await lstat(resolved);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("O arquivo selecionado não é uma cópia regular.");
    return resolved;
  }
}

async function resolveSaveTarget(saveDirectory: string, allowedRoots: readonly string[]) {
  const requested = path.resolve(saveDirectory);
  const parentDirectory = await resolveAuthorizedPath(path.dirname(requested), allowedRoots, "directory");
  const name = path.basename(requested);
  if (!name || name === "." || name === "..") throw new Error("Diretório de save inválido.");
  const target = path.join(parentDirectory, name);
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isDirectory())
      throw new Error("O destino do save não é uma pasta local regular.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return { parentDirectory, saveDirectory: target };
}

async function directoryExists(directory: string): Promise<boolean> {
  try {
    const info = await lstat(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("O save atual não é uma pasta local regular.");
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function inspectSaveTree(
  directory: string,
  onProgress?: (files: number, bytes: number) => void,
): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  async function visit(current: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const target = path.resolve(current, entry.name);
      if (!isWithin(directory, target)) throw new Error("O save contém um caminho que sai do diretório selecionado.");
      if (entry.isSymbolicLink()) throw new Error("O save contém link simbólico; backup bloqueado por segurança.");
      if (entry.isDirectory()) await visit(target);
      else if (entry.isFile()) {
        const info = await stat(target);
        files += 1;
        bytes += info.size;
        if (files % 512 === 0) onProgress?.(files, bytes);
      } else throw new Error("O save contém um tipo de arquivo não suportado para backup.");
    }
  }
  await visit(directory);
  onProgress?.(files, bytes);
  return { files, bytes };
}

function mapArchiveProgress(
  value: ArchiveProgress,
  start: number,
  end: number,
  stage: BackupOperationStage,
  message: string,
): Pick<
  BackupProgress,
  "stage" | "percent" | "filesCompleted" | "totalFiles" | "bytesCompleted" | "totalBytes" | "message"
> {
  const ratio =
    value.totalBytes > 0
      ? value.bytesCompleted / value.totalBytes
      : value.totalFiles > 0
        ? value.filesCompleted / value.totalFiles
        : 1;
  return {
    stage,
    percent: Math.min(end, Math.max(start, Math.floor(start + Math.max(0, Math.min(1, ratio)) * (end - start)))),
    filesCompleted: value.filesCompleted,
    totalFiles: value.totalFiles,
    bytesCompleted: value.bytesCompleted,
    totalBytes: value.totalBytes,
    message,
  };
}

function summaryOf(record: ServerBackupRecord, profileName: string): ServerBackupSummary {
  return {
    id: record.id,
    serverId: record.serverId,
    profileId: record.profileId,
    profileName,
    createdAt: record.createdAt,
    sizeBytes: record.sizeBytes,
    sha256: record.sha256,
    kind: record.kind ?? "manual",
    displayName: record.displayName ?? null,
    pinned: record.pinned ?? false,
  };
}

function normalizeBackupDisplayName(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const normalized = value.trim();
  if (!normalized) return null;
  if (normalized.length > 80) throw new Error("O nome do backup deve ter no máximo 80 caracteres.");
  if (/[\u0000-\u001f\u007f]/.test(normalized)) throw new Error("O nome do backup contém caracteres inválidos.");
  return normalized;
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
    if (
      bytesRead !== 4 ||
      signature[0] !== 0x50 ||
      signature[1] !== 0x4b ||
      signature[2] !== 0x03 ||
      signature[3] !== 0x04
    )
      throw new Error("O arquivo criado não tem uma assinatura ZIP válida.");
  } finally {
    await handle.close();
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk as Buffer);
  return { sizeBytes: metadata.size, sha256: hash.digest("hex") };
}
