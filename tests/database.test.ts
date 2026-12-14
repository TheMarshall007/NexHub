import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { migrateDatabase } from "../src/db/database.js";
import { ServerRepository } from "../src/db/server-repository.js";

const openDatabases: Database.Database[] = [];

function repository() {
  const database = new Database(":memory:");
  openDatabases.push(database);
  migrateDatabase(database);
  return new ServerRepository(database);
}

afterEach(() => {
  for (const database of openDatabases.splice(0)) database.close();
});

describe("SQLite server persistence", () => {
  it("migrates schema and persists a server", () => {
    const servers = repository();
    servers.add({
      id: "test-server",
      name: "Fixture",
      game: "Test",
      adapter: "generic",
      executablePath: "C:\\fake\\server.exe",
      workingDirectory: "C:\\fake",
    });
    expect(servers.get("test-server")?.state).toBe("OFFLINE");
    expect(servers.get("test-server")?.profiles).toEqual([
      expect.objectContaining({ id: "default-test-server", name: "Fixture" }),
    ]);
    expect(servers.list()).toHaveLength(1);
    servers.setState("test-server", "RUNNING");
    expect(servers.get("test-server")?.state).toBe("RUNNING");
  });

  it("migrates legacy connection ports without losing existing rows", () => {
    const database = new Database(":memory:");
    openDatabases.push(database);
    database.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL) STRICT;
      INSERT INTO schema_migrations(version, applied_at) VALUES
        (1, 'fixture'), (2, 'fixture'), (3, 'fixture'), (4, 'fixture'), (5, 'fixture');
      CREATE TABLE servers (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, game TEXT NOT NULL,
        adapter TEXT NOT NULL CHECK(adapter IN ('generic', 'project-zomboid')),
        description TEXT NOT NULL DEFAULT '', executable_path TEXT NOT NULL, working_directory TEXT NOT NULL,
        args_json TEXT NOT NULL, host TEXT NOT NULL, port INTEGER, max_players INTEGER,
        estimated_ram_mb INTEGER NOT NULL DEFAULT 1024, rcon_port INTEGER, rcon_password_env TEXT,
        startup_timeout_seconds INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
        state TEXT NOT NULL DEFAULT 'OFFLINE', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        environment_json TEXT NOT NULL DEFAULT '{}', public_host TEXT, shutdown_input TEXT,
        shutdown_timeout_seconds INTEGER NOT NULL DEFAULT 30, auto_shutdown_after_minutes INTEGER,
        shutdown_warning_minutes INTEGER NOT NULL DEFAULT 5, startup_grace_minutes INTEGER NOT NULL DEFAULT 10
      ) STRICT;
      CREATE TABLE server_sessions (
        id INTEGER PRIMARY KEY, server_id TEXT NOT NULL, started_at TEXT NOT NULL,
        stopped_at TEXT, exit_code INTEGER, start_reason TEXT NOT NULL
      ) STRICT;
      INSERT INTO servers(id, name, game, adapter, executable_path, working_directory, args_json, host, port,
        startup_timeout_seconds, created_at, updated_at)
      VALUES ('legacy-pz', 'Legacy PZ', 'Project Zomboid', 'project-zomboid', 'C:\\pz\\start.bat', 'C:\\pz', '[]', '127.0.0.1', 16261, 180, 'fixture', 'fixture'),
        ('legacy-generic', 'Legacy Generic', 'Generic', 'generic', 'C:\\game\\start.exe', 'C:\\game', '[]', '127.0.0.1', 27016, 180, 'fixture', 'fixture');
    `);
    migrateDatabase(database);
    const rows = database
      .prepare("SELECT id, port, game_port, game_protocol, monitoring_port FROM servers ORDER BY id")
      .all() as {
      id: string;
      port: number;
      game_port: number;
      game_protocol: string;
      monitoring_port: number | null;
    }[];
    expect(rows).toEqual([
      { id: "legacy-generic", port: 27016, game_port: 27016, game_protocol: "tcp", monitoring_port: 27016 },
      { id: "legacy-pz", port: 16261, game_port: 16261, game_protocol: "udp", monitoring_port: null },
    ]);
  });

  it("enforces unique IDs and accepts audit events", () => {
    const servers = repository();
    const record = {
      id: "test-server",
      name: "Fixture",
      game: "Test",
      adapter: "generic" as const,
      executablePath: "C:\\fake\\server.exe",
      workingDirectory: "C:\\fake",
    };
    servers.add(record);
    expect(() => servers.add(record)).toThrow();
    expect(() => servers.audit("test.event", "test-server", "user-1", { ok: true })).not.toThrow();
  });

  it("persists notification lifecycle, unread counts, reads, and 90-day pruning", () => {
    const servers = repository();
    const base = {
      operationId: "operation-1",
      serverId: null,
      serverName: "Fixture",
      profileName: null,
      action: "start",
      source: "web" as const,
      actor: "Administrador local",
      status: "pending" as const,
      message: "Solicitação recebida.",
    };
    const id = servers.createNotification(base);
    expect(servers.countUnreadNotifications()).toBe(1);
    expect(servers.updateNotification("operation-1", "success", "ONLINE confirmado.")).toBe(true);
    expect(servers.listNotifications()).toMatchObject([
      { id, status: "success", message: "ONLINE confirmado.", resolvedAt: expect.any(String) },
    ]);
    expect(servers.markNotificationRead(id)).toBe(true);
    expect(servers.countUnreadNotifications()).toBe(0);
    expect(servers.createNotification({ ...base, operationId: "old-operation" })).toBeGreaterThan(id);
    expect(servers.pruneNotifications(new Date(Date.now() + 60_000))).toBe(2);
    expect(servers.listNotifications()).toEqual([]);
  });

  it("persists multiple launch profiles independently", () => {
    const servers = repository();
    servers.add({
      id: "worlds-server",
      name: "Worlds",
      game: "Fixture",
      adapter: "generic",
      executablePath: "C:\\fake\\old-world.bat",
      workingDirectory: "C:\\fake",
      saveDirectory: "C:\\fake\\saves\\old",
      profiles: [
        {
          id: "old-world",
          name: "Old World",
          executablePath: "C:\\fake\\old-world.bat",
          workingDirectory: "C:\\fake",
          saveDirectory: "C:\\fake\\saves\\old",
          args: [],
        },
        {
          id: "new-world",
          name: "New World",
          executablePath: "C:\\fake\\new-world.bat",
          workingDirectory: "C:\\fake",
          saveDirectory: "C:\\fake\\saves\\new",
          args: [],
        },
      ],
    });
    expect(servers.get("worlds-server")?.profiles.map((profile) => profile.id)).toEqual(["old-world", "new-world"]);
  });

  it("persists Discord start requests through terminal delivery states", () => {
    const servers = repository();
    servers.add({
      id: "discord-start-server",
      name: "Discord fixture",
      game: "Fixture",
      adapter: "generic",
      executablePath: "C:\\fake\\server.exe",
      workingDirectory: "C:\\fake",
    });
    const request = {
      id: "request-1",
      serverId: "discord-start-server",
      profileId: "default-discord-start-server",
      requesterId: "discord-user",
    };

    servers.createDiscordStartRequest(request);
    expect(servers.getPendingDiscordStartRequest(request.serverId)).toMatchObject({
      id: request.id,
      state: "pending",
      requesterId: request.requesterId,
    });
    expect(servers.markDiscordStartRequestStarting(request.id)).toBe(true);
    expect(servers.markDiscordStartRequestStarting(request.id)).toBe(false);
    expect(servers.markDiscordStartRequestUnconfirmed(request.id, "Still waiting for adapter readiness.")).toBe(true);
    expect(() =>
      servers.createDiscordStartRequest({ ...request, id: "request-2", requesterId: "another-user" }),
    ).toThrow();
    expect(servers.completeDiscordStartRequest(request.id, "online", null)).toBe(true);
    expect(servers.completeDiscordStartRequest(request.id, "failed", "late failure")).toBe(false);
    expect(servers.getDiscordStartRequest(request.id)).toMatchObject({
      state: "online",
      reason: null,
      completedAt: expect.any(String),
    });
    expect(servers.getPendingDiscordStartRequest(request.serverId)).toBeUndefined();
  });
});
