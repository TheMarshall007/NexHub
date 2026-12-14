import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { migrateDatabase } from "../src/db/database.js";
import { ServerRepository } from "../src/db/server-repository.js";
import { ProcessManager } from "../src/services/process-manager.js";
import { BackupService } from "../src/services/backup-service.js";
import { createZipArchive } from "../src/services/backup-archive.js";
import { ServerService } from "../src/services/server-service.js";
import { buildAdminApi } from "../src/web/admin-api.js";
import { initializeWebToken, loadWebAuth } from "../src/web/auth.js";

const roots = new Set<string>();
const databases: Database.Database[] = [];
const token = "T".repeat(43);
const host = "127.0.0.1:32109";
const origin = `http://${host}`;

afterEach(async () => {
  for (const database of databases.splice(0)) database.close();
  for (const root of roots) await rm(root, { recursive: true, force: true });
  roots.clear();
});

function cookie(response: { headers: Record<string, string | string[] | undefined> }): string {
  const value = response.headers["set-cookie"];
  const header = Array.isArray(value) ? value[0] : value;
  if (!header) throw new Error("Expected a session cookie.");
  return header.split(";")[0]!;
}

async function fixture(makeBackupService?: (repository: ServerRepository) => BackupService) {
  const database = new Database(":memory:");
  databases.push(database);
  migrateDatabase(database);
  const repository = new ServerRepository(database);
  const service = new ServerService(repository, [path.resolve("tests/fixtures")]);
  const processManager = new ProcessManager(repository, { processInspector: async () => [] });
  const backupService =
    makeBackupService?.(repository) ??
    new BackupService(repository, { dataDirectory: os.tmpdir(), allowedRoots: [path.resolve("tests/fixtures")] });
  const app = await buildAdminApi({
    repository,
    service,
    processManager,
    backupService,
    adminToken: token,
    sessionKey: Buffer.alloc(32, 7),
    port: 32109,
    staticDirectory: path.resolve("tests/fixtures/missing-web-dist"),
    discordStatus: () => ({ configured: false, connected: false, user: null }),
  });
  return { app, repository, service, processManager, backupService };
}

async function authenticated(app: Awaited<ReturnType<typeof buildAdminApi>>) {
  const preflight = await app.inject({ method: "GET", url: "/api/auth/csrf", headers: { host } });
  const csrf = preflight.json<{ csrfToken: string }>().csrfToken;
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: { host, origin, cookie: cookie(preflight), "x-csrf-token": csrf },
    payload: { token },
  });
  expect(login.statusCode).toBe(200);
  return { cookie: cookie(login), csrf: login.json<{ csrfToken: string }>().csrfToken };
}

describe("local admin authentication and API security", () => {
  it("lists notifications and protects read mutations with the admin session and CSRF", async () => {
    const { app, repository } = await fixture();
    const operationId = "notification-fixture";
    repository.createNotification({
      operationId,
      serverId: null,
      serverName: "Fixture Server",
      profileName: "World One",
      action: "start",
      source: "web",
      actor: "Administrador local",
      status: "pending",
      message: "Solicitação recebida.",
    });
    try {
      expect((await app.inject({ method: "GET", url: "/api/notifications", headers: { host } })).statusCode).toBe(401);
      const session = await authenticated(app);
      const headers = { host, origin, cookie: session.cookie, "x-csrf-token": session.csrf };
      const listed = await app.inject({ method: "GET", url: "/api/notifications", headers });
      expect(listed.statusCode).toBe(200);
      expect(listed.json<{ unreadCount: number; notifications: { operationId: string }[] }>()).toMatchObject({
        unreadCount: 1,
        notifications: [{ operationId }],
      });
      expect((await app.inject({ method: "PATCH", url: "/api/notifications/1/read", headers })).statusCode).toBe(200);
      expect(repository.countUnreadNotifications()).toBe(0);
    } finally {
      await app.close();
    }
  });

  it("returns active backup progress when a web start is blocked", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "nexhost-operation-progress-"));
    roots.add(directory);
    const saveDirectory = path.join(directory, "save");
    await mkdir(saveDirectory, { recursive: true });
    await writeFile(path.join(saveDirectory, "map.bin"), "fixture world");
    let markArchiveEntered!: () => void;
    const archiveEntered = new Promise<void>((resolve) => {
      markArchiveEntered = resolve;
    });
    let releaseArchive!: () => void;
    const archiveGate = new Promise<void>((resolve) => {
      releaseArchive = resolve;
    });
    let backupService!: BackupService;
    const { app, repository, processManager } = await fixture((repo) => {
      backupService = new BackupService(repo, {
        dataDirectory: path.join(directory, "data"),
        allowedRoots: [directory],
        createArchive: async (source, archive, onProgress) => {
          markArchiveEntered();
          await archiveGate;
          await createZipArchive(source, archive, onProgress);
        },
      });
      return backupService;
    });
    repository.add({
      id: "progress-server",
      name: "Progress server",
      game: "Fixture",
      adapter: "generic",
      executablePath: path.join(directory, "server.exe"),
      workingDirectory: directory,
      saveDirectory,
      profiles: [
        {
          id: "world-main",
          name: "Main World",
          executablePath: path.join(directory, "server.exe"),
          workingDirectory: directory,
          saveDirectory,
          args: [],
        },
      ],
    });
    const operation = processManager.withOfflineServerLock("progress-server", () =>
      backupService.create("progress-server", "world-main", "tester"),
    );
    try {
      await archiveEntered;
      const session = await authenticated(app);
      const headers = { host, origin, cookie: session.cookie, "x-csrf-token": session.csrf };
      const progressResponse = await app.inject({ method: "GET", url: "/api/operations/progress", headers });
      expect(progressResponse.json<{ progress: { serverId: string; action: string }[] }>().progress).toEqual([
        expect.objectContaining({ serverId: "progress-server", action: "backup" }),
      ]);
      const blocked = await app.inject({
        method: "POST",
        url: "/api/servers/progress-server/start",
        headers,
        payload: {},
      });
      expect(blocked.statusCode).toBe(409);
      expect(
        blocked.json<{ operationProgress: { profileName: string; state: string } }>().operationProgress,
      ).toMatchObject({ profileName: "Main World", state: "running" });
    } finally {
      releaseArchive();
      await operation;
      await app.close();
    }
  });

  it("stores a salted token hash and verifies credentials without storing the token", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "serverdock-auth-"));
    roots.add(directory);
    const generated = await initializeWebToken(directory);
    expect(generated).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    const record = await readFile(path.join(directory, "web-admin-auth.json"), "utf8");
    expect(record).not.toContain(generated);
    const auth = await loadWebAuth(directory);
    expect(auth.verify(generated!)).toBe(true);
    expect(auth.verify("wrong-token".padEnd(43, "x"))).toBe(false);
    expect(await initializeWebToken(directory)).toBeUndefined();
    const rotated = await initializeWebToken(directory, true);
    expect(rotated).not.toBe(generated);
    const rotatedAuth = await loadWebAuth(directory);
    expect(rotatedAuth.verify(rotated!)).toBe(true);
    expect(rotatedAuth.verify(generated!)).toBe(false);
  });

  it("rejects invalid Host, Origin, missing login CSRF and unauthenticated access", async () => {
    const { app } = await fixture();
    try {
      expect(
        (await app.inject({ method: "GET", url: "/api/servers", headers: { host: "evil.example" } })).statusCode,
      ).toBe(421);
      expect(
        (await app.inject({ method: "GET", url: "/api/servers", headers: { host, origin: "http://evil.example" } }))
          .statusCode,
      ).toBe(403);
      expect((await app.inject({ method: "GET", url: "/api/servers", headers: { host } })).statusCode).toBe(401);
      expect((await app.inject({ method: "GET", url: "/api/operations/progress", headers: { host } })).statusCode).toBe(
        401,
      );
      const preflight = await app.inject({ method: "GET", url: "/api/auth/csrf", headers: { host } });
      const response = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { host, origin, cookie: cookie(preflight) },
        payload: { token },
      });
      expect(response.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it("requires a session and CSRF token for writes, then serves the shared database", async () => {
    const { app, repository } = await fixture();
    try {
      const session = await authenticated(app);
      const headers = { host, origin, cookie: session.cookie, "x-csrf-token": session.csrf };
      const blocked = await app.inject({
        method: "POST",
        url: "/api/settings/roots",
        headers: { host, origin, cookie: session.cookie },
        payload: { action: "add", path: path.resolve("tests/fixtures") },
      });
      expect(blocked.statusCode).toBe(403);
      const created = await app.inject({
        method: "POST",
        url: "/api/servers",
        headers,
        payload: {
          id: "web-server",
          name: "Web server",
          game: "Fixture",
          adapter: "generic",
          executablePath: path.resolve("tests/fixtures/exit-check.cmd"),
          workingDirectory: path.resolve("tests/fixtures"),
        },
      });
      expect(created.statusCode).toBe(201);
      expect(repository.get("web-server")?.name).toBe("Web server");
      const listed = await app.inject({
        method: "GET",
        url: "/api/servers",
        headers: { host, cookie: session.cookie },
      });
      expect(listed.json<{ servers: { id: string }[] }>().servers.map((server) => server.id)).toEqual(["web-server"]);
      expect(repository.listAudit().some((entry) => entry.action === "web.server.added")).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("invalidates a captured authenticated cookie when logging out", async () => {
    const { app } = await fixture();
    try {
      const session = await authenticated(app);
      const headers = { host, origin, cookie: session.cookie, "x-csrf-token": session.csrf };
      expect(
        (await app.inject({ method: "GET", url: "/api/servers", headers: { host, cookie: session.cookie } }))
          .statusCode,
      ).toBe(200);
      expect((await app.inject({ method: "POST", url: "/api/auth/logout", headers })).statusCode).toBe(204);
      expect(
        (await app.inject({ method: "GET", url: "/api/servers", headers: { host, cookie: session.cookie } }))
          .statusCode,
      ).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("returns player protocol, monitoring, and RCON fields without a legacy connection port", async () => {
    const { app } = await fixture();
    try {
      const session = await authenticated(app);
      const headers = { host, origin, cookie: session.cookie, "x-csrf-token": session.csrf };
      const created = await app.inject({
        method: "POST",
        url: "/api/servers",
        headers,
        payload: {
          id: "pz-separated",
          name: "PZ separated ports",
          game: "Project Zomboid",
          adapter: "project-zomboid",
          executablePath: path.resolve("tests/fixtures/exit-check.cmd"),
          workingDirectory: path.resolve("tests/fixtures"),
          gamePort: 16261,
          gameProtocol: "udp",
          monitoringPort: 16262,
          rconPort: 27015,
          rconPasswordEnv: "PZ_TEST_RCON",
        },
      });
      expect(created.statusCode).toBe(201);
      const result = created.json<{ server: Record<string, unknown> }>().server;
      expect(result).toMatchObject({ gamePort: 16261, gameProtocol: "udp", monitoringPort: 16262, rconPort: 27015 });
      expect(result).not.toHaveProperty("port");
    } finally {
      await app.close();
    }
  });
});
