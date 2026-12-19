import crypto from "node:crypto";
import { access, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import helmet from "@fastify/helmet";
import secureSession from "@fastify/secure-session";
import fastifyStatic from "@fastify/static";
import { serverConfigSchema, type ServerRecord } from "../domain/server.js";
import { ServerRepository } from "../db/server-repository.js";
import { config } from "../config.js";
import { getHostSnapshot } from "../host/resources.js";
import { normalizeUserPath } from "../security/paths.js";
import { ProcessManager } from "../services/process-manager.js";
import type { ServerStartAssessment } from "../services/process-manager.js";
import { ServerService } from "../services/server-service.js";
import { BackupService } from "../services/backup-service.js";
import { NotificationService } from "../services/notification-service.js";
import { loadWebAuth } from "./auth.js";
import { z } from "zod";

declare module "@fastify/secure-session" {
  interface SessionData {
    admin: boolean;
    csrf: string;
    generation: number;
  }
}

export interface AdminApiOptions {
  repository: ServerRepository;
  service: ServerService;
  processManager: ProcessManager;
  backupService: BackupService;
  notificationService?: NotificationService;
  dataDir?: string;
  port?: number;
  adminToken?: string;
  sessionKey?: Buffer;
  discordStatus?: () => {
    configured: boolean;
    connected: boolean;
    user: string | null;
    commandRegistration?: {
      state: "not_configured" | "pending" | "success" | "failed";
      lastAttemptAt: string | null;
      error: string | null;
    };
  };
  registerDiscordCommands?: () => Promise<void>;
  staticDirectory?: string;
}

const mutationMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const serverId = zServerId();
const loginSchema = z.object({
  token: z
    .string()
    .min(32)
    .max(256)
    .regex(/^[A-Za-z0-9_-]+$/),
});
const serverWriteSchema = serverConfigSchema;

function zServerId() {
  return /^[a-z0-9][a-z0-9_-]{1,47}$/;
}

function loopback(remoteAddress: string | undefined): boolean {
  return remoteAddress === "127.0.0.1" || remoteAddress === "::1" || remoteAddress === "::ffff:127.0.0.1";
}

function serverView(server: ServerRecord, options: AdminApiOptions, startAssessment?: ServerStartAssessment) {
  const activeProfileId = options.repository.getManagedProcess(server.id)?.profileId ?? null;
  return {
    ...server,
    activeProfileId,
    activeProfileName: server.profiles.find((profile) => profile.id === activeProfileId)?.name ?? null,
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
    hasRcon: Boolean(server.rconPort && server.rconPasswordEnv),
    managed: options.processManager.isManaged(server.id),
    supportsShutdown: options.processManager.supportsShutdown(server),
    adapterCapabilities: options.processManager.capabilitiesFor(server),
    maintenance: options.repository.getMaintenance(server.id) ?? { enabled: false, reason: "", updatedAt: "" },
    startBlockers: startAssessment?.blockers ?? [],
    startResources: startAssessment?.resources ?? null,
  };
}

async function assessedServerViews(servers: readonly ServerRecord[], options: AdminApiOptions) {
  const assessments = await options.processManager.getStartAssessments(servers);
  return servers.map((server) => serverView(server, options, assessments.get(server.id)));
}

function csrfFrom(request: FastifyRequest): string | undefined {
  const value = request.headers["x-csrf-token"];
  return typeof value === "string" ? value : undefined;
}

function tokenMatches(left: string | undefined, right: unknown): boolean {
  if (!left || typeof right !== "string") return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sessionAdmin(request: FastifyRequest, generation: number): boolean {
  return request.session.get("admin") === true && request.session.get("generation") === generation;
}

function invalid(reply: FastifyReply, message: string, statusCode = 400) {
  return reply.code(statusCode).send({ error: message });
}

export async function buildAdminApi(options: AdminApiOptions): Promise<FastifyInstance> {
  const dataDir = options.dataDir ?? config.dataDir;
  const port = options.port ?? config.webAdminPort;
  const expectedHost = `127.0.0.1:${port}`;
  const expectedOrigin = `http://${expectedHost}`;
  const auth = options.adminToken
    ? {
        sessionKey: options.sessionKey ?? crypto.randomBytes(32),
        verify: (token: string) => tokenMatches(token, options.adminToken),
      }
    : await loadWebAuth(dataDir);
  const app = Fastify({
    logger: false,
    trustProxy: false,
    bodyLimit: 128 * 1024,
    routerOptions: { maxParamLength: 100 },
  });
  const notificationService =
    options.notificationService ??
    new NotificationService(options.repository, options.backupService, options.processManager);
  app.addHook("onClose", async () => {
    if (!options.notificationService) notificationService.close();
  });
  let sessionGeneration = 0;

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
      },
    },
    crossOriginResourcePolicy: { policy: "same-origin" },
    referrerPolicy: { policy: "no-referrer" },
  });
  await app.register(secureSession, {
    key: auth.sessionKey,
    cookieName: "serverdock_session",
    cookie: { path: "/", httpOnly: true, secure: false, sameSite: "strict", maxAge: 3600 },
  });

  app.addHook("onRequest", async (request, reply) => {
    if (!loopback(request.socket.remoteAddress)) return invalid(reply, "Loopback access only.", 403);
    if (request.headers.host !== expectedHost) return invalid(reply, "Invalid Host header.", 421);
    const origin = request.headers.origin;
    const devOriginAllowed = process.env["SERVERDOCK_WEB_DEV_MODE"] === "1" && origin === "http://127.0.0.1:5173";
    if (origin !== undefined && origin !== expectedOrigin && !devOriginAllowed)
      return invalid(reply, "Invalid request origin.", 403);
    if (mutationMethods.has(request.method) && origin !== expectedOrigin && !devOriginAllowed)
      return invalid(reply, "Origin is required for changes.", 403);
  });

  const csrfPreHandler = async (request: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    if (!tokenMatches(csrfFrom(request), request.session.get("csrf"))) {
      invalid(reply, "CSRF validation failed.", 403);
      return false;
    }
    return true;
  };
  const adminPreHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!sessionAdmin(request, sessionGeneration)) return invalid(reply, "Authentication required.", 401);
    if (mutationMethods.has(request.method) && !(await csrfPreHandler(request, reply))) return;
  };

  app.get("/api/auth/csrf", async (request, reply) => {
    let csrf = request.session.get("csrf");
    if (typeof csrf !== "string") {
      csrf = crypto.randomBytes(32).toString("base64url");
      request.session.set("csrf", csrf);
    }
    return reply.header("Cache-Control", "no-store").send({ csrfToken: csrf });
  });

  app.post(
    "/api/auth/login",
    {
      preHandler: async (request, reply) => {
        if (!(await csrfPreHandler(request, reply))) return reply;
      },
    },
    async (request, reply) => {
      const body = loginSchema.safeParse(request.body);
      if (!body.success) return invalid(reply, "Invalid token format.", 400);
      const address = request.socket.remoteAddress ?? "unknown";
      const bucket = loginFailures.get(address);
      if (bucket && bucket.lockedUntil > Date.now()) return invalid(reply, "Too many attempts. Try again later.", 429);
      if (!auth.verify(body.data.token)) {
        const next =
          bucket && bucket.windowStarted > Date.now() - 15 * 60_000
            ? bucket
            : { failures: 0, windowStarted: Date.now(), lockedUntil: 0 };
        next.failures += 1;
        if (next.failures >= 5) next.lockedUntil = Date.now() + 15 * 60_000;
        loginFailures.set(address, next);
        return invalid(reply, "Invalid admin token.", 401);
      }
      loginFailures.delete(address);
      request.session.regenerate();
      const csrf = crypto.randomBytes(32).toString("base64url");
      request.session.set("admin", true);
      request.session.set("csrf", csrf);
      request.session.set("generation", sessionGeneration);
      return reply.header("Cache-Control", "no-store").send({ authenticated: true, csrfToken: csrf });
    },
  );

  app.get("/api/auth/session", async (request, reply) => {
    return reply.header("Cache-Control", "no-store").send({
      authenticated: sessionAdmin(request, sessionGeneration),
      csrfToken: sessionAdmin(request, sessionGeneration) ? request.session.get("csrf") : null,
    });
  });

  app.post("/api/auth/logout", { preHandler: adminPreHandler }, async (request, reply) => {
    sessionGeneration += 1;
    request.session.delete();
    return reply.code(204).send();
  });

  app.get("/api/overview", { preHandler: adminPreHandler }, async () => {
    const servers = options.repository.list();
    const [serverViews, host, resources] = await Promise.all([
      assessedServerViews(servers, options),
      getHostSnapshot(),
      options.processManager.getResourceSnapshot(),
    ]);
    return {
      servers: serverViews,
      host: { ...host, ...resources },
      managedCount: options.processManager.activeCount,
      discord: options.discordStatus?.() ?? {
        configured: false,
        connected: false,
        user: null,
        commandRegistration: { state: "not_configured" as const, lastAttemptAt: null, error: null },
      },
    };
  });

  app.get("/api/servers", { preHandler: adminPreHandler }, async () => ({
    servers: await assessedServerViews(options.repository.list(), options),
  }));
  app.post("/api/servers", { preHandler: adminPreHandler }, async (request, reply) => {
    const input = serverWriteSchema.safeParse(request.body);
    if (!input.success)
      return invalid(reply, input.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
    try {
      const server = await options.service.add(input.data);
      options.repository.audit("web.server.added", server.id, "local-web", { adapter: server.adapter });
      return reply.code(201).send({ server: serverView(options.repository.get(server.id)!, options) });
    } catch (error) {
      return invalid(reply, error instanceof Error ? error.message : "Server validation failed.");
    }
  });

  app.put("/api/servers/:id", { preHandler: adminPreHandler }, async (request, reply) => {
    const id = (request.params as { id: string }).id;
    if (!serverId.test(id)) return invalid(reply, "Invalid server ID.");
    const current = options.repository.get(id);
    if (!current) return invalid(reply, "Server not found.", 404);
    const input = serverWriteSchema.safeParse({ ...current, ...(request.body as Record<string, unknown>), id });
    if (!input.success)
      return invalid(reply, input.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
    try {
      const server = await options.processManager.withOfflineServerLock(id, () =>
        options.service.update(id, input.data),
      );
      options.repository.audit("web.server.updated", id, "local-web", { adapter: server.adapter });
      return { server: serverView(options.repository.get(id)!, options) };
    } catch (error) {
      return invalid(reply, error instanceof Error ? error.message : "Server validation failed.");
    }
  });

  app.delete("/api/servers/:id", { preHandler: adminPreHandler }, async (request, reply) => {
    const id = (request.params as { id: string }).id;
    if (!serverId.test(id)) return invalid(reply, "Invalid server ID.");
    const server = options.repository.get(id);
    if (!server) return invalid(reply, "Server not found.", 404);
    try {
      await options.processManager.withOfflineServerLock(id, async () => options.service.remove(id));
    } catch (error) {
      return invalid(reply, error instanceof Error ? error.message : "Server removal failed.", 409);
    }
    options.repository.audit("web.server.removed", id, "local-web");
    return reply.code(204).send();
  });

  app.get("/api/servers/:id/players", { preHandler: adminPreHandler }, async (request, reply) => {
    const id = (request.params as { id: string }).id;
    const server = options.repository.get(id);
    if (!server) return invalid(reply, "Server not found.", 404);
    const supported = options.processManager.supportsPlayerList(server);
    const players = supported ? await options.processManager.getPlayers(server) : null;
    return { players, supported };
  });

  app.get("/api/backups", { preHandler: adminPreHandler }, async () => ({
    backups: options.repository.list().flatMap((server) => options.backupService.list(server.id)),
    progress: options.backupService.listProgress(),
    policies: options.repository.list().flatMap((server) => options.backupService.listProfileStates(server.id)),
  }));

  app.get("/api/operations/progress", { preHandler: adminPreHandler }, async () => ({
    progress: options.backupService.listProgress(),
  }));

  app.get("/api/servers/:id/backups", { preHandler: adminPreHandler }, async (request, reply) => {
    const id = (request.params as { id: string }).id;
    if (!serverId.test(id)) return invalid(reply, "Invalid server ID.");
    if (!options.repository.get(id)) return invalid(reply, "Server not found.", 404);
    return {
      backups: options.backupService.list(id),
      progress: options.backupService.listProgress().filter((item) => item.serverId === id),
      policies: options.backupService.listProfileStates(id),
    };
  });

  app.put("/api/servers/:id/backups/policies/:profileId", { preHandler: adminPreHandler }, async (request, reply) => {
    const { id, profileId } = request.params as { id: string; profileId: string };
    const body = z
      .object({ maxBackups: z.number().int().min(2).max(50), intervalHours: z.number().int().min(0).max(168) })
      .safeParse(request.body);
    if (!serverId.test(id) || !/^[a-z0-9][a-z0-9_-]{1,79}$/.test(profileId))
      return invalid(reply, "Identificador inválido.");
    const server = options.repository.get(id);
    if (!server) return invalid(reply, "Servidor não encontrado.", 404);
    if (!server.profiles.some((profile) => profile.id === profileId))
      return invalid(reply, "Mundo não encontrado neste servidor.", 404);
    if (!body.success) return invalid(reply, "Política de backup inválida.");
    try {
      return { policy: options.backupService.setPolicy(profileId, body.data) };
    } catch (error) {
      return invalid(reply, error instanceof Error ? error.message : "Não foi possível salvar a política.", 400);
    }
  });

  app.post(
    "/api/servers/:id/backups/policies/:profileId/reset-cooldown",
    { preHandler: adminPreHandler },
    async (request, reply) => {
      const { id, profileId } = request.params as { id: string; profileId: string };
      if (!serverId.test(id) || !/^[a-z0-9][a-z0-9_-]{1,79}$/.test(profileId))
        return invalid(reply, "Identificador inválido.");
      const server = options.repository.get(id);
      if (!server) return invalid(reply, "Servidor não encontrado.", 404);
      if (!server.profiles.some((profile) => profile.id === profileId))
        return invalid(reply, "Mundo não encontrado neste servidor.", 404);
      return { policy: options.backupService.grantCooldownBypass(profileId) };
    },
  );

  app.post("/api/servers/:id/backups", { preHandler: adminPreHandler }, async (request, reply) => {
    const id = (request.params as { id: string }).id;
    const body = z
      .object({
        profileId: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,79}$/),
        displayName: z.string().max(80).nullable().optional(),
      })
      .safeParse(request.body);
    if (!serverId.test(id)) return invalid(reply, "Invalid server ID.");
    if (!body.success) return invalid(reply, "Mundo inválido.");
    try {
      const result = await options.processManager.withOfflineServerLock(id, () =>
        options.backupService.create(id, body.data.profileId, "local-web", undefined, body.data.displayName),
      );
      return reply.code(201).send({
        backup: options.backupService.list(id).find((item) => item.id === result.backup.id),
        removedOlderBackups: result.removedOlderBackups,
        warning: result.retentionWarning,
      });
    } catch (error) {
      return invalid(reply, error instanceof Error ? error.message : "Backup falhou.", 409);
    }
  });

  app.post("/api/servers/:id/backups/:backupId/restore", { preHandler: adminPreHandler }, async (request, reply) => {
    const { id, backupId } = request.params as { id: string; backupId: string };
    if (!serverId.test(id)) return invalid(reply, "Invalid server ID.");
    const body = z.object({ createSafetyBackup: z.boolean().default(true) }).safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, "Opção de cópia de segurança inválida.");
    try {
      const result = await options.processManager.withOfflineServerLock(id, () =>
        options.backupService.restore(id, backupId, "local-web", undefined, body.data.createSafetyBackup),
      );
      return { backup: result.backup, safetyBackup: result.safetyBackup, warning: result.warning };
    } catch (error) {
      return invalid(reply, error instanceof Error ? error.message : "Restauração falhou.", 409);
    }
  });

  app.patch("/api/servers/:id/backups/:backupId/name", { preHandler: adminPreHandler }, async (request, reply) => {
    const { id, backupId } = request.params as { id: string; backupId: string };
    if (!serverId.test(id)) return invalid(reply, "Invalid server ID.");
    const body = z.object({ displayName: z.string().max(80).nullable() }).safeParse(request.body);
    if (!body.success) return invalid(reply, "Nome de backup inválido.");
    try {
      return { backup: options.backupService.rename(id, backupId, body.data.displayName, "local-web") };
    } catch (error) {
      return invalid(reply, error instanceof Error ? error.message : "Não foi possível renomear o backup.", 409);
    }
  });

  app.post("/api/servers/:id/backups/:backupId/pin", { preHandler: adminPreHandler }, async (request, reply) => {
    const { id, backupId } = request.params as { id: string; backupId: string };
    if (!serverId.test(id)) return invalid(reply, "Identificador de servidor inválido.");
    const body = z.object({ pinned: z.boolean() }).safeParse(request.body);
    if (!body.success) return invalid(reply, "Opção de fixação inválida.");
    try {
      return { backup: options.backupService.pin(id, backupId, body.data.pinned, "local-web") };
    } catch (error) {
      return invalid(reply, error instanceof Error ? error.message : "Não foi possível fixar o backup.", 409);
    }
  });

  app.delete("/api/servers/:id/backups/:backupId", { preHandler: adminPreHandler }, async (request, reply) => {
    const { id, backupId } = request.params as { id: string; backupId: string };
    if (!serverId.test(id)) return invalid(reply, "Identificador de servidor inválido.");
    try {
      await options.backupService.delete(id, backupId, "local-web");
      return { deleted: true };
    } catch (error) {
      return invalid(reply, error instanceof Error ? error.message : "Não foi possível excluir o backup.", 409);
    }
  });

  app.get("/api/reminders", { preHandler: adminPreHandler }, async () => ({
    reminders: options.repository.listReminders().map((reminder) => {
      const server = options.repository.get(reminder.serverId);
      return {
        ...reminder,
        serverName: server?.name ?? "Servidor removido",
        profileName: server?.profiles.find((profile) => profile.id === reminder.profileId)?.name ?? null,
      };
    }),
  }));

  app.post("/api/reminders", { preHandler: adminPreHandler }, async (request, reply) => {
    const body = z
      .object({
        serverId: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,47}$/),
        profileId: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,79}$/).nullable(),
        message: z.string().trim().min(1).max(500),
      })
      .safeParse(request.body);
    if (!body.success) return invalid(reply, "Preencha um lembrete válido de até 500 caracteres.");
    const server = options.repository.get(body.data.serverId);
    if (!server) return invalid(reply, "Servidor não encontrado.", 404);
    if (body.data.profileId && !server.profiles.some((profile) => profile.id === body.data.profileId))
      return invalid(reply, "Mundo não encontrado neste servidor.", 404);
    const id = crypto.randomUUID();
    options.repository.addReminder({
      id,
      serverId: server.id,
      profileId: body.data.profileId,
      message: body.data.message,
      createdBy: "local-web",
    });
    options.repository.audit("server.reminder.created", server.id, "local-web", {
      reminderId: id,
      profileId: body.data.profileId,
    });
    return reply.code(201).send({ reminder: options.repository.listReminders(server.id, false).find((item) => item.id === id) });
  });

  app.patch("/api/reminders/:id/complete", { preHandler: adminPreHandler }, async (request, reply) => {
    const id = (request.params as { id: string }).id;
    if (!/^[0-9a-f-]{36}$/i.test(id)) return invalid(reply, "Identificador de lembrete inválido.");
    const reminder = options.repository.listReminders().find((item) => item.id === id);
    if (!reminder) return invalid(reply, "Lembrete não encontrado.", 404);
    if (!options.repository.completeReminder(id, "local-web")) return invalid(reply, "Lembrete já concluído.", 409);
    options.repository.audit("server.reminder.completed", reminder.serverId, "local-web", { reminderId: id });
    return { completed: true };
  });

  for (const action of ["start", "stop", "restart"] as const) {
    app.post(`/api/servers/:id/${action}`, { preHandler: adminPreHandler }, async (request, reply) => {
      const id = (request.params as { id: string }).id;
      const server = options.repository.get(id);
      if (!server) return invalid(reply, "Server not found.", 404);
      const body =
        action === "start"
          ? z
              .object({
                profileId: z
                  .string()
                  .regex(/^[a-z0-9][a-z0-9_-]{1,79}$/)
                  .optional(),
              })
              .safeParse(request.body ?? {})
          : undefined;
      if (body && !body.success) return invalid(reply, "Perfil de mundo inválido.");
      const requestedProfile = body?.success
        ? server.profiles.find((profile) => profile.id === body.data.profileId)
        : undefined;
      const reminderProfileId =
        action === "start"
          ? requestedProfile?.id ?? server.profiles[0]?.id
          : options.repository.getManagedProcess(server.id)?.profileId;
      const operationId = notificationService.begin(server, action, "web", "local-web", requestedProfile?.name);
      try {
        if (action === "start") {
          notificationService.remind(server, reminderProfileId, "antes da inicialização");
          await options.processManager.start(server, "local-web", body!.success ? body!.data.profileId : undefined);
        } else if (action === "stop") await options.processManager.stop(server, "local-web");
        else await options.processManager.restart(server, "local-web");
        const finalState = options.repository.get(id)?.state;
        const success = action === "stop" ? finalState === "OFFLINE" : finalState === "ONLINE";
        if (action === "stop" && success)
          notificationService.remind(server, reminderProfileId, "após desligar");
        if (action === "restart" && success)
          notificationService.remind(server, reminderProfileId, "antes da inicialização");
        notificationService.finish(
          operationId,
          success ? "success" : "unconfirmed",
          success
            ? `${action} confirmado: ${finalState}.`
            : `Estado atual ${finalState ?? "desconhecido"}; conclusão não confirmada.`,
        );
        return { server: serverView(options.repository.get(id)!, options) };
      } catch (error) {
        notificationService.finish(
          operationId,
          "failed",
          error instanceof Error ? error.message : "Operação do servidor falhou.",
        );
        const activeOperation = action === "start" ? options.backupService.getProgress(id) : undefined;
        if (activeOperation) {
          return reply.code(409).send({
            error: error instanceof Error ? error.message : "Início bloqueado por uma operação em andamento.",
            operationProgress: activeOperation,
          });
        }
        return invalid(reply, error instanceof Error ? error.message : "Server operation failed.", 409);
      }
    });
  }

  app.put("/api/servers/:id/maintenance", { preHandler: adminPreHandler }, async (request, reply) => {
    const id = (request.params as { id: string }).id;
    const server = options.repository.get(id);
    if (!server) return invalid(reply, "Server not found.", 404);
    const body = request.body as { enabled?: unknown; reason?: unknown };
    if (typeof body?.enabled !== "boolean" || typeof body.reason !== "string" || body.reason.length > 300)
      return invalid(reply, "Invalid maintenance settings.");
    if (options.processManager.isManaged(id) || !["OFFLINE", "MAINTENANCE"].includes(server.state))
      return invalid(reply, "Maintenance can only be changed while the server is confirmed offline.", 409);
    options.repository.setMaintenance(id, body.enabled, body.reason.trim());
    options.repository.audit("web.server.maintenance", id, "local-web", { enabled: body.enabled });
    return { server: serverView(options.repository.get(id)!, options) };
  });

  app.get("/api/host", { preHandler: adminPreHandler }, async () => ({
    ...(await getHostSnapshot()),
    ...(await options.processManager.getResourceSnapshot()),
  }));
  app.get("/api/logs", { preHandler: adminPreHandler }, async (request) => {
    const limit = Number((request.query as { limit?: string }).limit ?? 100);
    return { audit: options.repository.listAudit(limit), sessions: options.repository.listSessions(limit) };
  });
  app.get("/api/notifications", { preHandler: adminPreHandler }, async (request) => {
    const query = request.query as { limit?: string; before?: string };
    const limit = Math.max(1, Math.min(100, Number(query.limit ?? 50) || 50));
    const beforeValue = query.before ? Number(query.before) : undefined;
    const notifications = options.repository.listNotifications(
      limit,
      Number.isSafeInteger(beforeValue) ? beforeValue : undefined,
    );
    return {
      notifications,
      unreadCount: options.repository.countUnreadNotifications(),
      hasMore: notifications.length === limit,
    };
  });
  app.patch("/api/notifications/:id/read", { preHandler: adminPreHandler }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isSafeInteger(id) || id < 1) return invalid(reply, "Identificador de notificação inválido.");
    if (!options.repository.markNotificationRead(id)) return invalid(reply, "Notificação não encontrada.", 404);
    return { unreadCount: options.repository.countUnreadNotifications() };
  });
  app.post("/api/notifications/read-all", { preHandler: adminPreHandler }, async () => ({
    markedRead: options.repository.markAllNotificationsRead(),
    unreadCount: options.repository.countUnreadNotifications(),
  }));
  app.get(
    "/api/discord",
    { preHandler: adminPreHandler },
    async () =>
      options.discordStatus?.() ?? {
        configured: false,
        connected: false,
        user: null,
        commandRegistration: { state: "not_configured" as const, lastAttemptAt: null, error: null },
      },
  );
  app.post("/api/discord/register", { preHandler: adminPreHandler }, async (request, reply) => {
    if (!options.registerDiscordCommands)
      return invalid(reply, "Registro de comandos Discord não está disponível.", 503);
    try {
      await options.registerDiscordCommands();
      options.repository.audit("web.discord.commands.registered", null, "local-web");
      return { discord: options.discordStatus?.() };
    } catch {
      const safeMessage =
        "O Discord recusou o registro. Confira as credenciais da aplicação, o servidor e as permissões do bot.";
      options.repository.audit("web.discord.commands.registration_failed", null, "local-web", {
        message: "Discord command registration failed",
      });
      return reply.code(502).send({
        error: safeMessage,
        discord: options.discordStatus?.(),
      });
    }
  });

  app.get("/api/settings", { preHandler: adminPreHandler }, async () => ({
    allowedRoots: options.service.allowedRoots,
    dataDirectory: dataDir,
    webAddress: expectedOrigin,
    discord: options.discordStatus?.() ?? {
      configured: false,
      connected: false,
      user: null,
      commandRegistration: { state: "not_configured" as const, lastAttemptAt: null, error: null },
    },
  }));

  app.post("/api/settings/roots", { preHandler: adminPreHandler }, async (request, reply) => {
    const body = request.body as { path?: unknown; action?: unknown };
    if (typeof body?.path !== "string" || !["add", "remove"].includes(String(body.action)))
      return invalid(reply, "Invalid directory request.");
    let directory: string;
    try {
      directory = await realpath(path.resolve(normalizeUserPath(body.path)));
      if (!(await stat(directory)).isDirectory()) return invalid(reply, "The selected path is not a directory.");
    } catch {
      return invalid(reply, "Directory does not exist or cannot be accessed.");
    }
    const environmentRoots = config.allowedServerRoots.map((root) => path.resolve(root));
    const currentRoots = [...options.service.allowedRoots];
    let next: string[];
    if (body.action === "add") {
      if (!currentRoots.includes(directory)) next = [...currentRoots, directory];
      else next = currentRoots;
      if (next.length > 20) return invalid(reply, "At most 20 directories can be authorized.");
    } else {
      if (environmentRoots.some((root) => path.resolve(root).toLowerCase() === directory.toLowerCase()))
        return invalid(reply, "A directory configured in ALLOWED_SERVER_ROOTS cannot be removed here.");
      const inUse = options.repository
        .list()
        .some((server) =>
          [server.executablePath, server.workingDirectory].some(
            (value) =>
              value.toLowerCase().startsWith(`${directory.toLowerCase()}${path.sep}`) ||
              value.toLowerCase() === directory.toLowerCase(),
          ),
        );
      if (inUse) return invalid(reply, "This directory is used by a registered server.", 409);
      next = currentRoots.filter((root) => root.toLowerCase() !== directory.toLowerCase());
    }
    options.repository.setSetting("allowedServerRoots", next);
    options.repository.audit("web.settings.roots.updated", null, "local-web", {
      action: body.action,
      count: next.length,
    });
    return { allowedRoots: next };
  });

  const staticDirectory =
    options.staticDirectory ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/dist");
  try {
    await access(path.join(staticDirectory, "index.html"));
    await app.register(fastifyStatic, { root: staticDirectory, prefix: "/", decorateReply: false });
    app.setNotFoundHandler(async (request, reply) => {
      if (request.url.startsWith("/api/")) return reply.code(404).send({ error: "Not found." });
      return reply.type("text/html; charset=utf-8").sendFile("index.html", staticDirectory);
    });
  } catch {
    app.get("/", async (_, reply) =>
      reply.type("text/plain").send("NexHost admin UI is not built. Run npm run web:build."),
    );
  }

  app.setErrorHandler((error, _request, reply) => {
    app.log.warn({ err: error }, "Local admin request failed");
    return reply.code(500).send({ error: "Internal request error." });
  });
  await app.ready();
  return app;
}

const loginFailures = new Map<string, { failures: number; windowStarted: number; lockedUntil: number }>();

export async function startAdminApi(options: AdminApiOptions): Promise<FastifyInstance> {
  const dataDir = options.dataDir ?? config.dataDir;
  try {
    await access(path.join(dataDir, "web-admin-auth.json"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new Error("Token local não configurado. Execute npm.cmd run setup antes de iniciar o NexHost.");
    }
    throw error;
  }
  const app = await buildAdminApi(options);
  await app.listen({ host: "127.0.0.1", port: options.port ?? config.webAdminPort });
  return app;
}
