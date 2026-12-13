import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { serverConfigSchema, type ServerRecord } from "../src/domain/server.js";
import { prepareServerLogFolder, serverLogDirectory, writeServerLog } from "../src/logging/server-logs.js";

const temporaryRoots: string[] = [];

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

function fixture(): ServerRecord {
  return {
    ...serverConfigSchema.parse({
      id: "pz-novo-mundo",
      name: "Zomboid Server",
      game: "Project Zomboid",
      adapter: "project-zomboid",
      executablePath: "C:\\Games\\pz\\StartServer64.bat",
      workingDirectory: "C:\\Games\\pz",
      logDirectory: "logs",
    }),
    state: "OFFLINE",
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
  };
}

describe("server log organization", () => {
  it("creates a stable per-server index with the configured native log path", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "nexhost-server-logs-"));
    temporaryRoots.push(dataDir);
    const server = fixture();

    prepareServerLogFolder(server, dataDir);

    const root = serverLogDirectory(server.id, dataDir);
    const index = await readFile(path.join(root, "LEIA-ME.txt"), "utf8");
    expect(index).toContain("Zomboid Server");
    expect(index).toContain(path.resolve(server.workingDirectory, "logs"));
    expect(index).toContain(path.join("nexhost", "runtime.jsonl"));
  });

  it("writes per-server JSONL diagnostics and redacts credential fields", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "nexhost-server-logs-"));
    temporaryRoots.push(dataDir);

    writeServerLog(
      "pz-novo-mundo",
      "error",
      "Falha no teste",
      {
        pid: 42,
        rconPassword: "do-not-write-this",
      },
      dataDir,
    );

    const file = path.join(serverLogDirectory("pz-novo-mundo", dataDir), "nexhost", "runtime.jsonl");
    const [line] = (await readFile(file, "utf8")).trim().split("\n");
    const record = JSON.parse(line!) as Record<string, unknown>;
    expect(record).toMatchObject({ application: "nexhost", serverId: "pz-novo-mundo", level: "error", pid: 42 });
    expect(record["rconPassword"]).toBe("[REDACTED]");
    expect(line).not.toContain("do-not-write-this");
  });
});
