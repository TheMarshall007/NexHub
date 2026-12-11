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
