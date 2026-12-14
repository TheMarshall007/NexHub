import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { migrateDatabase } from "../src/db/database.js";
import { ServerRepository } from "../src/db/server-repository.js";
import { ProcessManager } from "../src/services/process-manager.js";
import { BackupService } from "../src/services/backup-service.js";
import { ServerService } from "../src/services/server-service.js";
import { startAdminApi } from "../src/web/admin-api.js";
import { initializeWebToken } from "../src/web/auth.js";

const roots: string[] = [];
const databases: Database.Database[] = [];

afterEach(async () => {
  for (const database of databases.splice(0)) database.close();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function apiOptions(dataDir: string) {
  const database = new Database(":memory:");
  databases.push(database);
  migrateDatabase(database);
  const repository = new ServerRepository(database);
  const service = new ServerService(repository, []);
  const processManager = new ProcessManager(repository, { processInspector: async () => [] });
  const backupService = new BackupService(repository, { dataDirectory: dataDir, allowedRoots: [] });
  return {
    dataDir,
    repository,
    service,
    processManager,
    backupService,
    port: 0,
    staticDirectory: path.join(dataDir, "missing-web-dist"),
    discordStatus: () => ({ configured: false, connected: false, user: null }),
  };
}

describe("admin API startup logging", () => {
  it("does not emit the admin token and requires explicit setup before first launch", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "nexhost-admin-startup-"));
    roots.push(dataDir);
    const generatedToken = await initializeWebToken(dataDir);
    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const app = await startAdminApi(apiOptions(dataDir));
    try {
      expect(consoleLog).not.toHaveBeenCalled();
      expect(generatedToken).toBeTruthy();
    } finally {
      await app.close();
    }

    const unconfigured = await mkdtemp(path.join(os.tmpdir(), "nexhost-admin-unconfigured-"));
    roots.push(unconfigured);
    await expect(startAdminApi(apiOptions(unconfigured))).rejects.toThrow("npm.cmd run setup");
  });
});
