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
      CREATE TABLE servers (id TEXT PRIMARY KEY, adapter TEXT NOT NULL, port INTEGER) STRICT;
      INSERT INTO servers(id, adapter, port) VALUES ('legacy-pz', 'project-zomboid', 16261), ('legacy-generic', 'generic', 27016);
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
});
