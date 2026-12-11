import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";

const fixtureRoot = path.resolve("tests/fixtures");
process.env["ALLOWED_SERVER_ROOTS"] = fixtureRoot;
process.env["HOST_MIN_FREE_MEMORY_MB"] = "1";
const { migrateDatabase } = await import("../src/db/database.js");
const { ServerRepository } = await import("../src/db/server-repository.js");
const { ProcessManager } = await import("../src/services/process-manager.js");
const databases: Database.Database[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("managed process launch", () => {
  it("runs an authorized fake script without passing the Discord token to it", async () => {
    const previousToken = process.env["DISCORD_TOKEN"];
    process.env["DISCORD_TOKEN"] = "fixture-secret";
    const database = new Database(":memory:");
    databases.push(database);
    migrateDatabase(database);
    const repository = new ServerRepository(database);
    repository.add({
      id: "fixture-server",
      name: "Fake process",
      game: "Fixture",
      adapter: "generic",
      executablePath: path.join(fixtureRoot, "exit-check.cmd"),
      workingDirectory: fixtureRoot,
      port: 49281,
      startupTimeoutSeconds: 5,
    });
    const manager = new ProcessManager(repository);
    try {
      await manager.start(repository.get("fixture-server")!, "test-user");
      expect(repository.get("fixture-server")?.state).toBe("OFFLINE");
      expect(manager.activeCount).toBe(0);
    } finally {
      if (previousToken === undefined) delete process.env["DISCORD_TOKEN"];
      else process.env["DISCORD_TOKEN"] = previousToken;
    }
  }, 10000);
});
