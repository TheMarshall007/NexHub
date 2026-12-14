import { open, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { openDatabase, migrateDatabase } from "./db/database.js";
import { ServerRepository } from "./db/server-repository.js";
import { ProcessManager } from "./services/process-manager.js";
import { BackupService } from "./services/backup-service.js";
import { NotificationService } from "./services/notification-service.js";
import { createBot } from "./discord/bot.js";
import { config } from "./config.js";
import { logger } from "./logging/logger.js";
import { prepareServerLogFolder } from "./logging/server-logs.js";
import { ServerService } from "./services/server-service.js";
import { startAdminApi } from "./web/admin-api.js";
import type { Client } from "discord.js";
import type { FastifyInstance } from "fastify";

async function acquireInstanceLock(): Promise<() => Promise<void>> {
  const filename = path.join(config.dataDir, "serverdock.pid");
  const writeLock = async () => {
    const handle = await open(filename, "wx");
    await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    await handle.close();
  };
  try {
    await writeLock();
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    const readLockPid = async () => {
      const prior = JSON.parse(await readFile(filename, "utf8")) as { pid?: unknown };
      if (typeof prior.pid !== "number" || !Number.isInteger(prior.pid))
        throw new Error("PID ausente no arquivo de instância.");
      return prior.pid;
    };
    let oldPid: number;
    try {
      oldPid = await readLockPid();
    } catch {
      throw new Error(
        `O arquivo de instância do NexHost não pôde ser validado. Confira ${path.join(config.dataDir, "serverdock.pid")} manualmente.`,
      );
    }
    const isAlive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (probeError) {
        if (
          probeError instanceof Error &&
          "code" in probeError &&
          (probeError.code === "ESRCH" || probeError.code === "EINVAL")
        )
          return false;
        return true;
      }
    };
    if (isAlive(oldPid)) throw new Error(`NexHost já está em execução ou o PID ${oldPid} não pode ser verificado.`);

    const cleanupPath = `${filename}.cleanup`;
    let cleanupHandle;
    try {
      cleanupHandle = await open(cleanupPath, "wx");
    } catch {
      throw new Error("Outra instância está validando um arquivo PID antigo. Tente novamente em alguns segundos.");
    }
    try {
      if ((await readLockPid()) !== oldPid || isAlive(oldPid))
        throw new Error("O estado do arquivo PID mudou; tente iniciar novamente.");
      await rm(filename);
      await writeLock();
    } finally {
      await cleanupHandle.close();
      await rm(cleanupPath, { force: true });
    }
  }
  return async () => {
    try {
      const current = JSON.parse(await readFile(filename, "utf8")) as { pid?: unknown };
      if (current.pid === process.pid) await rm(filename, { force: true });
    } catch {
      // The lock may already have been removed during a recovery operation.
    }
  };
}

async function main(): Promise<void> {
  const database = await openDatabase();
  migrateDatabase(database);
  let releaseLock: (() => Promise<void>) | undefined;
  let client: Client | undefined;
  let adminApi: FastifyInstance | undefined;
  let notificationService: NotificationService | undefined;
  try {
    releaseLock = await acquireInstanceLock();
    const repository = new ServerRepository(database);
    for (const server of repository.list()) {
      try {
        prepareServerLogFolder(server);
      } catch (error) {
        logger.warn({ serverId: server.id, err: error }, "Falha ao preparar pasta de logs do servidor");
      }
    }
    repository.markUnknownAfterRestart();
    const roots = () => repository.getSetting<string[]>("allowedServerRoots") ?? config.allowedServerRoots;
    const service = new ServerService(repository, roots);
    const processManager = new ProcessManager(repository);
    const backupService = new BackupService(repository, {
      dataDirectory: config.dataDir,
      allowedRoots: roots,
    });
    notificationService = new NotificationService(repository, backupService, processManager);
    notificationService.reconcilePending();
    await processManager.reconcilePersistedProcesses();
    processManager.startProcessMonitoring();

    if (config.webAdminEnabled) {
      adminApi = await startAdminApi({
        repository,
        service,
        processManager,
        backupService,
        notificationService,
        discordStatus: () => ({
          configured: Boolean(config.discordToken && config.guildId),
          connected: client?.isReady() ?? false,
          user: client?.user?.tag ?? null,
        }),
      });
    }

    if (config.discordToken && config.guildId) {
      client = createBot(repository, processManager, backupService, notificationService);
      try {
        await client.login(config.discordToken);
      } catch {
        client.destroy();
        client = undefined;
        logger.warn("Discord login failed; local admin panel remains active");
      }
    } else {
      logger.info("Discord is not configured; local admin panel can run independently");
    }
  } catch (error) {
    client?.destroy();
    notificationService?.close();
    if (adminApi) await adminApi.close();
    database.close();
    await releaseLock?.();
    throw error;
  }

  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    logger.info("Stopping NexHost");
    client?.destroy();
    notificationService?.close();
    if (adminApi) await adminApi.close();
    database.close();
    await releaseLock?.();
  };
  process.once("SIGINT", () => void close());
  process.once("SIGTERM", () => void close());
  logger.info(
    { web: config.webAdminEnabled ? `http://127.0.0.1:${config.webAdminPort}` : "disabled" },
    "NexHost started",
  );
}

main().catch((error: unknown) => {
  logger.fatal({ err: error }, "NexHost failed to start");
  process.exitCode = 1;
});
