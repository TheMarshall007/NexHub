import { randomUUID } from "node:crypto";
import type { ServerRepository, NotificationSource, NotificationStatus } from "../db/server-repository.js";
import type { ServerRecord } from "../domain/server.js";
import type { BackupProgress, BackupService } from "./backup-service.js";
import type { ProcessManager } from "./process-manager.js";
import { formatDuration, getProgressTiming } from "../domain/progress-timing.js";

function safeMessage(value: string): string {
  return value
    .replace(/[A-Za-z]:\\[^\r\n]*/g, "[caminho local]")
    .replace(/\\\\[^\r\n]*/g, "[caminho local]")
    .replace(/(?:^|\s)\/(?:[^/\s]+\/)+[^\s]*/g, " [caminho local]")
    .replace(/\b(token|password|senha|secret|credential)\s*[:=]\s*\S+/gi, "$1=[redigido]")
    .slice(0, 1000);
}

export class NotificationService {
  private readonly unsubscribeProgress: () => void;
  private readonly unsubscribeState: (() => void) | undefined;
  private readonly activeServerOperations = new Set<string>();
  private readonly lastProgressWrite = new Map<string, number>();
  private readonly discordActors = new Map<string, string>();

  constructor(
    private readonly repository: ServerRepository,
    backupService: BackupService,
    processManager?: ProcessManager,
  ) {
    this.unsubscribeProgress = backupService.subscribe((progress) => this.onBackupProgress(progress));
    this.unsubscribeState = processManager?.subscribeStateChanges((serverId, state) => {
      if (state === "ERROR" && !this.activeServerOperations.has(serverId)) {
        const server = this.repository.get(serverId);
        this.event({
          ...(server ? { server } : { serverId }),
          action: "Servidor encerrou inesperadamente",
          source: "system",
          actor: "NexHost",
          status: "warning",
          message: "O processo do servidor terminou fora de uma operação confirmada.",
        });
      }
    });
    this.repository.pruneNotifications(new Date(Date.now() - 90 * 24 * 60 * 60 * 1000));
  }

  rememberDiscordActor(id: string, displayName: string, username: string): void {
    this.discordActors.delete(id);
    this.discordActors.set(id, `${displayName} (@${username}, ID: ${id})`.slice(0, 160));
    if (this.discordActors.size > 500) {
      const oldest = this.discordActors.keys().next().value as string | undefined;
      if (oldest) this.discordActors.delete(oldest);
    }
  }

  private actorFor(source: NotificationSource, actor: string): string {
    if (source === "web") return "Administrador local";
    if (source === "system") return "NexHost";
    return this.discordActors.get(actor) ?? actor.slice(0, 100);
  }

  begin(server: ServerRecord, action: string, source: NotificationSource, actor: string, profileName?: string): string {
    const operationId = randomUUID();
    this.activeServerOperations.add(server.id);
    this.repository.createNotification({
      operationId,
      serverId: server.id,
      serverName: server.name,
      profileName: profileName ?? null,
      action,
      source,
      actor: this.actorFor(source, actor),
      status: "pending",
      message: "Solicitação recebida; aguardando confirmação.",
    });
    return operationId;
  }

  beginHost(action: string, source: NotificationSource, actor: string, serverName = "Host"): string {
    const operationId = randomUUID();
    this.repository.createNotification({
      operationId,
      serverId: null,
      serverName,
      profileName: null,
      action,
      source,
      actor: this.actorFor(source, actor),
      status: "pending",
      message: "Solicitação recebida; aguardando confirmação.",
    });
    return operationId;
  }

  remind(server: ServerRecord, profileId: string | undefined, moment: "após desligar" | "antes da inicialização"): string[] {
    const reminders = this.repository.pendingReminders(server.id, profileId);
    if (!reminders.length) return [];
    const profileName = server.profiles.find((profile) => profile.id === profileId)?.name;
    const messages = reminders.map((reminder) => reminder.message);
    this.event({
      server,
      ...(profileName ? { profileName } : {}),
      action: `Lembrete ${moment}`,
      source: "system",
      actor: "NexHost",
      status: "warning",
      message: messages.map((message) => `• ${message}`).join(" "),
    });
    return messages;
  }

  finish(operationId: string, status: NotificationStatus, message: string): void {
    this.repository.updateNotification(operationId, status, safeMessage(message));
    const notification = this.repository.listNotifications(100).find((item) => item.operationId === operationId);
    if (notification?.serverId) this.activeServerOperations.delete(notification.serverId);
  }

  event(options: {
    operationId?: string;
    server?: ServerRecord;
    serverName?: string;
    serverId?: string | null;
    profileName?: string;
    action: string;
    source: NotificationSource;
    actor: string;
    status: NotificationStatus;
    message: string;
  }): void {
    this.repository.createNotification({
      operationId: options.operationId ?? randomUUID(),
      serverId: options.server?.id ?? options.serverId ?? null,
      serverName: options.server?.name ?? options.serverName ?? "Host",
      profileName: options.profileName ?? null,
      action: options.action,
      source: options.source,
      actor: this.actorFor(options.source, options.actor),
      status: options.status,
      message: safeMessage(options.message),
    });
  }

  reconcilePending(): void {
    for (const item of this.repository.listPendingNotifications()) {
      this.finish(
        item.operationId,
        "unconfirmed",
        "O NexHost reiniciou antes de confirmar o resultado desta opera\u00e7\u00e3o.",
      );
    }
  }

  close(): void {
    this.unsubscribeProgress();
    this.unsubscribeState?.();
  }

  private onBackupProgress(progress: BackupProgress): void {
    const now = Date.now();
    const lastWrite = this.lastProgressWrite.get(progress.operationId);
    if (progress.state === "running" && lastWrite !== undefined && now - lastWrite < 1000) return;
    this.lastProgressWrite.set(progress.operationId, now);
    const server = this.repository.get(progress.serverId);
    const source: NotificationSource = progress.actorId === "local-web" ? "web" : "discord";
    const timing = getProgressTiming(progress);
    const elapsed = formatDuration(timing.elapsedSeconds);
    const eta =
      timing.estimatedRemainingSeconds === undefined
        ? ""
        : ` \u00b7 restam cerca de ${formatDuration(timing.estimatedRemainingSeconds)}`;
    const stage = (
      {
        preparing: "Preparando",
        compressing: "Compactando",
        validating: "Validando",
        retaining: "Aplicando reten\u00e7\u00e3o",
        extracting: "Extraindo",
        preserving: "Preservando o save atual",
        installing: "Instalando o save",
      } as const
    )[progress.stage];
    const message =
      progress.state === "running"
        ? `${stage} \u00b7 ${progress.percent}% \u00b7 ${progress.filesCompleted}/${progress.totalFiles} arquivos \u00b7 decorrido ${elapsed}${eta}`
        : (progress.message ??
          (progress.state === "complete" ? "Opera\u00e7\u00e3o conclu\u00edda." : "A opera\u00e7\u00e3o falhou."));
    const status: NotificationStatus =
      progress.state === "running"
        ? "pending"
        : progress.state === "complete"
          ? /aviso/i.test(message)
            ? "warning"
            : "success"
          : "failed";
    const found = this.repository.updateNotification(progress.operationId, status, safeMessage(message));
    if (!found) {
      this.repository.createNotification({
        operationId: progress.operationId,
        serverId: server?.id ?? progress.serverId,
        serverName: server?.name ?? "Servidor removido",
        profileName: progress.profileName,
        action: progress.action === "backup" ? "Criar backup" : "Restaurar backup",
        source,
        actor: this.actorFor(source, progress.actorId),
        status,
        message: safeMessage(message),
      });
    }
    if (progress.state !== "running") this.lastProgressWrite.delete(progress.operationId);
  }
}
