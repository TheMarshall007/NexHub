import { open, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { openDatabase, migrateDatabase } from "./db/database.js";
import { ServerRepository } from "./db/server-repository.js";
import { ProcessManager } from "./services/process-manager.js";
import { createBot } from "./discord/bot.js";
import { config } from "./config.js";
import { logger } from "./logging/logger.js";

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
      throw new Error("O arquivo de instância não pôde ser validado. Confira data/serverdock.pid manualmente.");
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
    if (isAlive(oldPid)) throw new Error(`ServerDock já está em execução ou o PID ${oldPid} não pode ser verificado.`);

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
  if (!config.discordToken || !config.guildId) {
    throw new Error("Configure DISCORD_TOKEN e DISCORD_GUILD_ID antes de iniciar o bot.");
  }
  const database = await openDatabase();
  migrateDatabase(database);
  const releaseLock = await acquireInstanceLock();
  const repository = new ServerRepository(database);
  repository.markUnknownAfterRestart();
  const processManager = new ProcessManager(repository);
  const client = createBot(repository, processManager);
  try {
    await client.login(config.discordToken);
  } catch (error) {
    client.destroy();
    database.close();
    await releaseLock();
    throw error;
  }
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    logger.info("Encerrando ServerDock");
    client.destroy();
    database.close();
    await releaseLock();
  };
  process.once("SIGINT", () => void close());
  process.once("SIGTERM", () => void close());
  logger.info("ServerDock inicializado");
}

main().catch((error: unknown) => {
  logger.fatal({ err: error }, "Falha ao iniciar ServerDock");
  process.exitCode = 1;
});
