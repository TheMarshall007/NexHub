import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { migrateDatabase } from "../src/db/database.js";
import { ServerRepository } from "../src/db/server-repository.js";
import { ServerService } from "../src/services/server-service.js";

const databases: Database.Database[] = [];
const root = path.resolve("tests/fixtures");

function fixture() {
  const database = new Database(":memory:");
  databases.push(database);
  migrateDatabase(database);
  const repository = new ServerRepository(database);
  return { repository, service: new ServerService(repository, [root]) };
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("server configuration edits", () => {
  it("updates one server while preserving its other fields", async () => {
    const { repository, service } = fixture();
    await service.add({
      id: "test-server",
      name: "Original",
      game: "Fixture",
      adapter: "generic",
      executablePath: path.join(root, "exit-check.cmd"),
      workingDirectory: root,
      environmentReferences: { GAME_WORLD: "LOCAL_WORLD" },
      args: [],
      estimatedRamMb: 2048,
    });
    const current = repository.get("test-server")!;
    await service.update("test-server", { ...current, name: "Edited" });
    const edited = repository.get("test-server")!;
    expect(edited.name).toBe("Edited");
    expect(edited.environmentReferences).toEqual({ GAME_WORLD: "LOCAL_WORLD" });
    expect(edited.estimatedRamMb).toBe(2048);
  });

  it("leaves the persisted server untouched when an edit is invalid", async () => {
    const { repository, service } = fixture();
    await service.add({
      id: "test-server",
      name: "Original",
      game: "Fixture",
      adapter: "generic",
      executablePath: path.join(root, "exit-check.cmd"),
      workingDirectory: root,
    });
    const current = repository.get("test-server")!;
    await expect(
      service.update("test-server", { ...current, name: "Changed", executablePath: path.join(root, "missing.exe") }),
    ).rejects.toThrow();
    expect(repository.get("test-server")?.name).toBe("Original");
  });

  it("normalizes quoted executable paths and rejects paths outside authorized roots", async () => {
    const { service } = fixture();
    const normalized = await service.validateExecutablePath(`"${path.join(root, "exit-check.cmd")}"`);
    expect(normalized.toLowerCase()).toBe(path.join(root, "exit-check.cmd").toLowerCase());
    await expect(service.validateExecutablePath("C:\\Windows\\System32\\cmd.exe")).rejects.toThrow("fora");
  });

  it("drops credential references and imports multiple configurations transactionally", async () => {
    const { repository, service } = fixture();
    const imported = await service.importMany([
      {
        id: "imported-server",
        name: "Imported",
        game: "Fixture",
        adapter: "generic",
        executablePath: path.join(root, "exit-check.cmd"),
        workingDirectory: root,
        rconPort: 27015,
        rconPasswordEnv: "LOCAL_SECRET",
        autoShutdownAfterMinutes: 30,
        DISCORD_TOKEN: "must-never-persist",
      },
    ]);
    expect(imported).toHaveLength(1);
    expect(repository.get("imported-server")).not.toHaveProperty("rconPasswordEnv");
    expect(repository.get("imported-server")).not.toHaveProperty("rconPort");
    expect(JSON.stringify(repository.get("imported-server"))).not.toContain("must-never-persist");
    await expect(
      service.importMany([
        {
          id: "new-one",
          name: "One",
          game: "Fixture",
          adapter: "generic",
          executablePath: path.join(root, "exit-check.cmd"),
          workingDirectory: root,
        },
        {
          id: "imported-server",
          name: "Duplicate",
          game: "Fixture",
          adapter: "generic",
          executablePath: path.join(root, "exit-check.cmd"),
          workingDirectory: root,
        },
      ]),
    ).rejects.toThrow("ID já cadastrado");
    expect(repository.get("new-one")).toBeUndefined();
  });
});
