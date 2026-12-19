import { randomUUID } from "node:crypto";
import type { ServerRepository, DiscordStartRequestRecord } from "../db/server-repository.js";
import type { ServerState } from "../domain/server.js";
import type { ProcessManager } from "./process-manager.js";
import { logger } from "../logging/logger.js";

type OriginalInteractionReply = (content: string) => Promise<void>;
type DirectMessage = (userId: string, content: string) => Promise<void>;
type TerminalState = Extract<DiscordStartRequestRecord["state"], "online" | "failed">;

export class DiscordStartNotificationService {
  private readonly originalReplies = new Map<string, OriginalInteractionReply>();
  private readonly unsubscribe: () => void;

  constructor(
    private readonly repository: ServerRepository,
    processManager: ProcessManager,
    private readonly sendDirectMessage: DirectMessage,
  ) {
    this.unsubscribe = processManager.subscribeStateChanges((serverId, state) => {
      void this.handleServerState(serverId, state).catch((error: unknown) =>
        logger.warn({ serverId, err: error }, "Failed to process Discord start notification state"),
      );
    });
    this.repository.pruneDiscordStartRequests(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));
  }

  createRequest(
    serverId: string,
    profileId: string,
    requesterId: string,
    originalReply?: OriginalInteractionReply,
  ): string {
    const id = randomUUID();
    this.repository.createDiscordStartRequest({ id, serverId, profileId, requesterId });
    if (originalReply) this.originalReplies.set(id, originalReply);
    this.repository.audit("discord.server.start.notification-requested", serverId, requesterId, {
      requestId: id,
      profileId,
    });
    this.repository.pruneDiscordStartRequests(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));
    return id;
  }

  async sendAccepted(requestId: string, reminderMessages: readonly string[] = []): Promise<void> {
    const request = this.getRequest(requestId);
    if (!request) return;
    const server = this.repository.get(request.serverId);
    const profile = server?.profiles.find((item) => item.id === request.profileId);
    const target = server?.name ?? "servidor";
    const world = profile ? " do mundo **" + profile.name + "**" : "";
    await this.deliver(
      request,
      "Solicitação aceita para **" +
        target +
        "**. O NexHost está aguardando a confirmação de disponibilidade" +
        world +
        "." +
        (reminderMessages.length ? "\n\nLembretes pendentes:\n" + reminderMessages.map((item) => "• " + item).join("\n") : ""),
    );
  }

  async failRequest(requestId: string, reason: string): Promise<void> {
    await this.complete(requestId, "failed", sanitizeReason(reason));
  }

  async reconcilePending(): Promise<void> {
    for (const request of this.repository.listPendingDiscordStartRequests())
      await this.reconcileRequest(request.id, true);
  }

  async reconcileRequest(requestId: string, afterRestart = false): Promise<void> {
    const request = this.getRequest(requestId);
    if (!request || !["pending", "starting", "unconfirmed"].includes(request.state)) return;
    const server = this.repository.get(request.serverId);
    const state = server?.state ?? "UNKNOWN";
    if (state === "ONLINE") {
      await this.complete(request.id, "online", null);
    } else if (state === "RUNNING") {
      await this.notifyUnconfirmed(
        request,
        "O processo está RUNNING, mas o adaptador ainda não confirmou a disponibilidade ONLINE.",
        afterRestart,
      );
    } else if (state === "ERROR" || state === "OFFLINE" || state === "MAINTENANCE" || state === "UNKNOWN") {
      await this.complete(
        request.id,
        "failed",
        (afterRestart
          ? "A solicitação pendente não pôde ser confirmada após a retomada. "
          : "A inicialização não foi confirmada. ") +
          "Estado atual: " +
          state +
          ".",
      );
    }
  }

  dispose(): void {
    this.unsubscribe();
    this.originalReplies.clear();
  }

  async handleServerState(serverId: string, state: ServerState): Promise<void> {
    const request = this.repository.getPendingDiscordStartRequest(serverId);
    if (!request) return;
    if (state === "STARTING") {
      this.repository.markDiscordStartRequestStarting(request.id);
      return;
    }
    if (state === "ONLINE") {
      await this.complete(request.id, "online", null);
      return;
    }
    if (state === "RUNNING") {
      await this.notifyUnconfirmed(
        request,
        "O processo está RUNNING, mas o adaptador ainda não confirmou a disponibilidade ONLINE.",
        false,
      );
      return;
    }
    if (state === "ERROR") {
      await this.complete(request.id, "failed", "O processo terminou com erro antes de o adaptador confirmar ONLINE.");
      return;
    }
    if (state === "OFFLINE" && request.state !== "pending") {
      await this.complete(request.id, "failed", "O processo encerrou antes de o adaptador confirmar ONLINE.");
    }
  }

  private async notifyUnconfirmed(
    request: DiscordStartRequestRecord,
    reason: string,
    afterRestart: boolean,
  ): Promise<void> {
    const changed = this.repository.markDiscordStartRequestUnconfirmed(request.id, reason);
    if (!changed && !afterRestart) return;
    const server = this.repository.get(request.serverId);
    const profile = server?.profiles.find((item) => item.id === request.profileId);
    const world = profile?.name ? "\nMundo: **" + profile.name + "**." : "";
    const restartNote = afterRestart
      ? " O NexHost reiniciou e continuará acompanhando o processo."
      : " O NexHost continuará acompanhando.";
    const message =
      "⚠️ **" +
      (server?.name ?? "Servidor") +
      "** está RUNNING, mas ainda não foi confirmado ONLINE." +
      world +
      "\n" +
      reason +
      restartNote;
    await this.deliver(request, message);
  }

  private async complete(requestId: string, result: TerminalState, reason: string | null): Promise<void> {
    const request = this.getRequest(requestId);
    if (!request || !this.repository.completeDiscordStartRequest(requestId, result, reason)) return;
    const server = this.repository.get(request.serverId);
    const profile = server?.profiles.find((item) => item.id === request.profileId);
    const serverName = server?.name ?? "Servidor";
    const profileName = profile?.name ? "\nMundo: **" + profile.name + "**." : "";
    let message: string;
    if (result === "online") {
      message = "✅ **" + serverName + "** está ONLINE." + profileName;
    } else {
      const state = server?.state ?? "UNKNOWN";
      message =
        "❌ **" +
        serverName +
        "** não chegou a ONLINE." +
        profileName +
        "\nEstado: **" +
        state +
        "**. " +
        (reason ?? "Falha sem detalhe adicional.");
    }
    const reminders = this.repository.pendingReminders(request.serverId, request.profileId);
    if (reminders.length) message += "\n\nLembretes pendentes:\n" + reminders.map((item) => "• " + item.message).join("\n");
    this.repository.audit("discord.server.start.notification-completed", request.serverId, request.requesterId, {
      requestId,
      result,
    });
    await this.deliver(request, message);
    this.originalReplies.delete(requestId);
  }

  private async deliver(request: DiscordStartRequestRecord, content: string): Promise<void> {
    const original = this.originalReplies.get(request.id);
    if (original) {
      try {
        await original(content);
        return;
      } catch (error) {
        logger.info(
          { requestId: request.id, err: error },
          "Original Discord interaction unavailable; using DM fallback",
        );
      }
    }
    try {
      await this.sendDirectMessage(request.requesterId, content);
    } catch (error) {
      this.repository.audit(
        "discord.server.start.notification-delivery-failed",
        request.serverId,
        request.requesterId,
        {
          requestId: request.id,
        },
      );
      logger.warn({ requestId: request.id, err: error }, "Could not deliver private Discord start notification");
    }
  }

  private getRequest(requestId: string): DiscordStartRequestRecord | undefined {
    return this.repository.getDiscordStartRequest(requestId);
  }
}

function sanitizeReason(reason: string): string {
  const cleaned = reason
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 500);
  if (/[A-Za-z]:[\\/]|\\\\|(?:^|\s)\/(?:[^/\s]+\/)+/.test(cleaned)) {
    return "Falha técnica durante a validação ou inicialização. Consulte os logs locais do NexHost.";
  }
  return cleaned || "Falha sem detalhe adicional.";
}
