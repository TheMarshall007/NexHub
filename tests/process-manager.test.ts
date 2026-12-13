import path from "node:path";
import os from "node:os";
import { rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import Database from "better-sqlite3";
import type { ServerRepository as ServerRepositoryType } from "../src/db/server-repository.js";
import type { ProcessManagerOptions } from "../src/services/process-manager.js";

const fixtureRoot = path.resolve("tests/fixtures");
process.env["ALLOWED_SERVER_ROOTS"] = fixtureRoot;
process.env["HOST_MIN_FREE_MEMORY_MB"] = "1";
const { migrateDatabase } = await import("../src/db/database.js");
const { ServerRepository } = await import("../src/db/server-repository.js");
const { ProcessManager, effectiveShutdownTimeoutSeconds } = await import("../src/services/process-manager.js");
const databases: Database.Database[] = [];
const spawnedPids: number[] = [];
const testLogDirectory = path.join(os.tmpdir(), `nexhost-process-manager-tests-${process.pid}`);

function makeProcessManager(repository: ServerRepositoryType, options: ProcessManagerOptions = {}) {
  return new ProcessManager(repository, { ...options, logDataDirectory: testLogDirectory });
}

afterAll(async () => {
  await rm(testLogDirectory, { recursive: true, force: true });
});

afterEach(() => {
  for (const pid of spawnedPids.splice(0)) {
    try {
      process.kill(pid);
    } catch {
      // Fixture process may have exited already.
    }
  }
  for (const database of databases.splice(0)) database.close();
});

describe("managed process launch", () => {
  it("allows enough time for Enshrouded to save before reporting a failed shutdown", () => {
    expect(effectiveShutdownTimeoutSeconds({ adapter: "enshrouded", shutdownTimeoutSeconds: 30 })).toBe(240);
    expect(effectiveShutdownTimeoutSeconds({ adapter: "enshrouded", shutdownTimeoutSeconds: 300 })).toBe(300);
    expect(effectiveShutdownTimeoutSeconds({ adapter: "generic", shutdownTimeoutSeconds: 30 })).toBe(30);
  });

  it("confirms Enshrouded shutdown by the game PID and then closes its launcher", async () => {
    const database = new Database(":memory:");
    databases.push(database);
    migrateDatabase(database);
    const repository = new ServerRepository(database);
    repository.add({
      id: "enshrouded-with-launcher",
      name: "Enshrouded fixture",
      game: "Enshrouded",
      adapter: "enshrouded",
      executablePath: path.join(fixtureRoot, "enshrouded_server.exe"),
      workingDirectory: fixtureRoot,
      gamePort: 41992,
      gameProtocol: "udp",
      estimatedRamMb: 128,
    });
    const server = repository.get("enshrouded-with-launcher")!;
    const identity = {
      pid: 765432,
      executablePath: server.executablePath,
      commandLine: `"${server.executablePath}"`,
      workingDirectory: server.workingDirectory,
    };
    const processInspector = vi.fn(async () => []);
    const manager = makeProcessManager(repository, { processInspector });
    const launcher = Object.assign(new EventEmitter(), {
      pid: 765431,
      exitCode: null,
      kill: vi.fn(),
    }) as unknown as ChildProcess;
    const internals = manager as unknown as {
      processes: Map<string, { pid: number; configHash: string; child: ChildProcess }>;
      adapters: Map<string, unknown>;
    };
    internals.processes.set(server.id, { pid: identity.pid, configHash: "fixture", child: launcher });
    internals.adapters.set("enshrouded", {
      capabilitiesFor: () => ({ gracefulShutdown: true }),
      shutdown: vi.fn(async () => true),
    });
    repository.setState(server.id, "RUNNING");

    await manager.stop(server, "test-user");

    expect(processInspector).toHaveBeenCalled();
    expect(launcher.kill).toHaveBeenCalledOnce();
    expect(repository.get(server.id)?.state).toBe("OFFLINE");
  });

  it("waits for the Enshrouded executable instead of mistaking its cmd launcher for the game", async () => {
    const database = new Database(":memory:");
    databases.push(database);
    migrateDatabase(database);
    const repository = new ServerRepository(database);
    repository.add({
      id: "enshrouded-start-race",
      name: "Enshrouded fixture",
      game: "Enshrouded",
      adapter: "enshrouded",
      executablePath: path.join(fixtureRoot, "enshrouded_server.exe"),
      workingDirectory: fixtureRoot,
      gamePort: 41992,
      gameProtocol: "udp",
      estimatedRamMb: 128,
    });
    const server = repository.get("enshrouded-start-race")!;
    const launcherIdentity = {
      pid: 23508,
      executablePath: "C:\\Windows\\System32\\cmd.exe",
      commandLine: `cmd.exe /c start "" /wait "${server.executablePath}"`,
      workingDirectory: server.workingDirectory,
    };
    const gameIdentity = {
      pid: 34104,
      executablePath: server.executablePath,
      commandLine: `"${server.executablePath}"`,
      workingDirectory: server.workingDirectory,
    };
    let inspection = 0;
    const manager = makeProcessManager(repository, {
      processInspector: vi.fn(async () => (inspection++ === 0 ? [launcherIdentity] : [launcherIdentity, gameIdentity])),
    });
    const child = Object.assign(new EventEmitter(), {
      pid: launcherIdentity.pid,
      exitCode: null,
    }) as unknown as ChildProcess;
    const internals = manager as unknown as {
      waitForEnshroudedPid: (child: ChildProcess, server: typeof server, timeoutMs: number) => Promise<number>;
    };

    const pid = await internals.waitForEnshroudedPid(child, server, 1000);

    expect(pid).toBe(gameIdentity.pid);
    expect(inspection).toBe(2);
  });

  it.each(["UNKNOWN", "OFFLINE"] as const)(
    "reattaches the persisted Enshrouded PID from %s and passes it to graceful shutdown",
    async (previousState) => {
      const database = new Database(":memory:");
      databases.push(database);
      migrateDatabase(database);
      const repository = new ServerRepository(database);
      repository.add({
        id: "reattached-ensh",
        name: "Enshrouded fixture",
        game: "Enshrouded",
        adapter: "enshrouded",
        executablePath: path.join(fixtureRoot, "enshrouded_server.exe"),
        workingDirectory: fixtureRoot,
        gamePort: 41992,
        gameProtocol: "udp",
        estimatedRamMb: 128,
      });
      const server = repository.get("reattached-ensh")!;
      const processId = server.id;
      const pid = 765432;
      const identity = {
        pid,
        executablePath: server.executablePath,
        commandLine: `"${server.executablePath}"`,
        workingDirectory: server.workingDirectory,
      };
      const configHash = createHash("sha256")
        .update(
          JSON.stringify({
            adapter: server.adapter,
            executablePath: path.resolve(server.executablePath),
            workingDirectory: path.resolve(server.workingDirectory),
            args: server.args,
            environmentReferences: server.environmentReferences,
            gamePort: server.gamePort,
            gameProtocol: server.gameProtocol,
            monitoringPort: server.monitoringPort,
            rconPort: server.rconPort,
            rconPasswordEnv: server.rconPasswordEnv,
          }),
        )
        .digest("hex");
      let inspections = 0;
      const manager = makeProcessManager(repository, {
        processInspector: async () => (inspections++ === 0 ? [identity] : []),
      });
      const managed = manager as unknown as {
        adapters: Map<string, unknown>;
      };
      repository.setManagedProcess(processId, pid, configHash, new Date().toISOString());
      repository.setState(processId, previousState);
      let shutdownPid: number | undefined;
      managed.adapters.set("enshrouded", {
        capabilitiesFor: () => ({ gracefulShutdown: true, readinessProbe: true }),
        checkReadiness: async () => ({ ready: true, source: "udp" }),
        shutdown: async (_server: unknown, suppliedPid?: number) => {
          shutdownPid = suppliedPid;
          return true;
        },
      });

      await manager.reconcilePersistedProcesses();
      expect(manager.isManaged(processId)).toBe(true);
      await manager.stop(repository.get(processId)!, "test-user");

      expect(shutdownPid).toBe(pid);
      expect(repository.get(processId)?.state).toBe("OFFLINE");
    },
    10000,
  );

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
      monitoringPort: 49281,
      startupTimeoutSeconds: 5,
    });
    const manager = makeProcessManager(repository, { processInspector: async () => [] });
    try {
      await manager.start(repository.get("fixture-server")!, "test-user");
      expect(repository.get("fixture-server")?.state).toBe("OFFLINE");
      expect(manager.activeCount).toBe(0);
    } finally {
      if (previousToken === undefined) delete process.env["DISCORD_TOKEN"];
      else process.env["DISCORD_TOKEN"] = previousToken;
    }
  }, 10000);

  it("allows a generic adapter without a player port when the process is identifiable", async () => {
    const database = new Database(":memory:");
    databases.push(database);
    migrateDatabase(database);
    const repository = new ServerRepository(database);
    repository.add({
      id: "portless-server",
      name: "Server without player port",
      game: "Fixture",
      adapter: "generic",
      executablePath: path.join(fixtureRoot, "exit-check.cmd"),
      workingDirectory: fixtureRoot,
    });
    const manager = makeProcessManager(repository, { processInspector: async () => [] });
    await expect(manager.start(repository.get("portless-server")!, "test-user")).resolves.toBeUndefined();
    for (let attempt = 0; attempt < 20 && repository.get("portless-server")?.state !== "OFFLINE"; attempt += 1)
      await new Promise((resolve) => setTimeout(resolve, 50));
    expect(repository.get("portless-server")?.state).toBe("OFFLINE");
  }, 10000);

  it("persists and reattaches a detached fixture process after a controller restart", async () => {
    const database = new Database(":memory:");
    databases.push(database);
    migrateDatabase(database);
    const repository = new ServerRepository(database);
    repository.add({
      id: "persistent-fixture",
      name: "Persistent fixture",
      game: "Fixture",
      adapter: "generic",
      executablePath: path.join(fixtureRoot, "hold-open.ps1"),
      workingDirectory: fixtureRoot,
      startupTimeoutSeconds: 5,
    });
    const original = makeProcessManager(repository, { processInspector: async () => [] });
    await original.start(repository.get("persistent-fixture")!, "test-user");
    const saved = repository.getManagedProcess("persistent-fixture");
    expect(saved?.pid).toBeGreaterThan(0);
    spawnedPids.push(saved!.pid);

    repository.markUnknownAfterRestart();
    const reattached = makeProcessManager(repository, {
      processInspector: async () => [
        {
          pid: saved!.pid,
          executablePath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
          commandLine: `powershell.exe -File "${path.join(fixtureRoot, "hold-open.ps1")}"`,
          workingDirectory: fixtureRoot,
        },
      ],
    });
    await reattached.reconcilePersistedProcesses();

    expect(reattached.isManaged("persistent-fixture")).toBe(true);
    expect(reattached.activeCount).toBe(1);
    expect(repository.get("persistent-fixture")?.state).toBe("RUNNING");
    const assessment = (await reattached.getStartAssessments([repository.get("persistent-fixture")!])).get(
      "persistent-fixture",
    )!;
    expect(assessment.blockers.join(" ")).toContain("processo gerenciado");
  }, 10000);

  it("reconciles UNKNOWN to offline only after process and configured-port checks pass", async () => {
    const database = new Database(":memory:");
    databases.push(database);
    migrateDatabase(database);
    const repository = new ServerRepository(database);
    repository.add({
      id: "unknown-server",
      name: "Unknown fixture",
      game: "Fixture",
      adapter: "generic",
      executablePath: path.join(fixtureRoot, "exit-check.cmd"),
      workingDirectory: fixtureRoot,
      estimatedRamMb: 128,
    });
    repository.setState("unknown-server", "UNKNOWN");
    const manager = makeProcessManager(repository, {
      processInspector: async () => [],
      portProbe: async () => ({ available: true }),
    });
    await expect(manager.start(repository.get("unknown-server")!, "test-user")).resolves.toBeUndefined();
    for (let attempt = 0; attempt < 20 && repository.get("unknown-server")?.state !== "OFFLINE"; attempt += 1)
      await new Promise((resolve) => setTimeout(resolve, 50));
    expect(repository.get("unknown-server")?.state).toBe("OFFLINE");
  }, 10000);

  it("clears a stale RUNNING state after confirming no matching process exists", async () => {
    const database = new Database(":memory:");
    databases.push(database);
    migrateDatabase(database);
    const repository = new ServerRepository(database);
    repository.add({
      id: "stale-running-fixture",
      name: "Stale running fixture",
      game: "Fixture",
      adapter: "generic",
      executablePath: path.join(fixtureRoot, "exit-check.cmd"),
      workingDirectory: fixtureRoot,
      estimatedRamMb: 128,
    });
    repository.setState("stale-running-fixture", "RUNNING");
    const manager = makeProcessManager(repository, { processInspector: async () => [] });

    await manager.reconcilePersistedProcesses();

    expect(repository.get("stale-running-fixture")?.state).toBe("OFFLINE");
    expect(manager.isManaged("stale-running-fixture")).toBe(false);
  });

  it("uses UDP occupancy only as a conflict and shows the reason", async () => {
    const database = new Database(":memory:");
    databases.push(database);
    migrateDatabase(database);
    const repository = new ServerRepository(database);
    repository.add({
      id: "pz-udp",
      name: "PZ UDP fixture",
      game: "Project Zomboid",
      adapter: "project-zomboid",
      executablePath: path.join(fixtureRoot, "exit-check.cmd"),
      workingDirectory: fixtureRoot,
      gamePort: 16261,
      gameProtocol: "udp",
      estimatedRamMb: 128,
    });
    const probes: string[] = [];
    const manager = makeProcessManager(repository, {
      processInspector: async () => [],
      portProbe: async (protocol, port) => {
        probes.push(`${protocol}:${port}`);
        return protocol === "udp"
          ? { available: false, reason: `A porta UDP ${port} está ocupada; ocupação não confirma prontidão.` }
          : { available: true };
      },
    });
    const server = repository.get("pz-udp")!;
    const assessment = (await manager.getStartAssessments([server])).get(server.id)!;
    expect(probes).toContain("udp:16261");
    expect(probes).not.toContain("tcp:16261");
    expect(assessment.blockers.join(" ")).toContain("UDP 16261 está ocupada");
  });

  it("blocks a configured UDP port already assigned to another server", async () => {
    const database = new Database(":memory:");
    databases.push(database);
    migrateDatabase(database);
    const repository = new ServerRepository(database);
    const shared = {
      game: "Project Zomboid",
      adapter: "project-zomboid" as const,
      executablePath: path.join(fixtureRoot, "exit-check.cmd"),
      workingDirectory: fixtureRoot,
      gamePort: 16261,
      gameProtocol: "udp" as const,
      estimatedRamMb: 128,
    };
    repository.add({ id: "pz-one", name: "PZ one", ...shared });
    repository.add({ id: "pz-two", name: "PZ two", ...shared, gamePort: 16262 });
    const manager = makeProcessManager(repository, {
      processInspector: async () => [],
      portProbe: async () => ({ available: true }),
    });
    const second = repository.get("pz-two")!;
    repository.update({ ...second, gamePort: 16261 });
    const assessment = (await manager.getStartAssessments([repository.get("pz-two")!])).get("pz-two")!;
    expect(assessment.blockers.join(" ")).toContain("Conflito UDP na porta 16261");
    expect(assessment.blockers.join(" ")).toContain("PZ one");
  });

  it("blocks when process identity cannot be checked or matches an existing instance", async () => {
    const database = new Database(":memory:");
    databases.push(database);
    migrateDatabase(database);
    const repository = new ServerRepository(database);
    repository.add({
      id: "identified-server",
      name: "Identified fixture",
      game: "Fixture",
      adapter: "generic",
      executablePath: path.join(fixtureRoot, "exit-check.cmd"),
      workingDirectory: fixtureRoot,
      estimatedRamMb: 128,
    });
    const server = repository.get("identified-server")!;
    repository.setState(server.id, "UNKNOWN");
    const unknownManager = makeProcessManager(repository, {
      processInspector: async () => {
        throw new Error("permission denied");
      },
    });
    expect(
      (await unknownManager.getStartAssessments([repository.get(server.id)!])).get(server.id)?.blockers.join(" "),
    ).toContain("verificar os processos existentes");

    const processManager = makeProcessManager(repository, {
      processInspector: async () => [
        {
          pid: 9001,
          executablePath: "C:\\Windows\\System32\\cmd.exe",
          commandLine: `cmd.exe /c \"${server.executablePath}\"`,
          workingDirectory: null,
        },
      ],
    });
    expect((await processManager.getStartAssessments([server])).get(server.id)?.blockers.join(" ")).toContain(
      "processo 9001 corresponde",
    );
  });

  it("explains memory reserved, requested RAM, and the configured free-memory floor", async () => {
    const database = new Database(":memory:");
    databases.push(database);
    migrateDatabase(database);
    const repository = new ServerRepository(database);
    repository.add({
      id: "large-server",
      name: "Large fixture",
      game: "Fixture",
      adapter: "generic",
      executablePath: path.join(fixtureRoot, "exit-check.cmd"),
      workingDirectory: fixtureRoot,
      estimatedRamMb: 262144,
    });
    const server = repository.get("large-server")!;
    const manager = makeProcessManager(repository, { processInspector: async () => [] });
    const assessment = (await manager.getStartAssessments([server])).get(server.id)!;
    expect(assessment.blockers.join(" ")).toContain("Memória insuficiente");
    expect(assessment.resources.requestedRamMb).toBe(262144);
    expect(assessment.resources.remainingAfterStartMb).toBeLessThan(assessment.resources.minimumFreeMemoryMb);
  });

  it("keeps Project Zomboid and Enshrouded process checks isolated per server", async () => {
    const database = new Database(":memory:");
    databases.push(database);
    migrateDatabase(database);
    const repository = new ServerRepository(database);
    repository.add({
      id: "pz-fixture",
      name: "Project Zomboid fixture",
      game: "Project Zomboid",
      adapter: "project-zomboid",
      executablePath: "C:\\Fixtures\\zomboid\\StartServer.bat",
      workingDirectory: "C:\\Fixtures\\zomboid",
      gamePort: 16261,
      gameProtocol: "udp",
      estimatedRamMb: 128,
    });
    repository.add({
      id: "ensh-fixture",
      name: "Enshrouded fixture",
      game: "Enshrouded",
      adapter: "enshrouded",
      executablePath: "C:\\Fixtures\\enshrouded\\enshrouded_server.exe",
      workingDirectory: "C:\\Fixtures\\enshrouded",
      gamePort: 15637,
      gameProtocol: "udp",
      estimatedRamMb: 128,
    });
    const pz = repository.get("pz-fixture")!;
    const ensh = repository.get("ensh-fixture")!;
    const pzProcess = {
      pid: 9001,
      executablePath: "C:\\Windows\\System32\\cmd.exe",
      commandLine: "",
      workingDirectory: null,
    };
    const enshProcess = {
      pid: 9002,
      executablePath: ensh.executablePath,
      commandLine: `"${ensh.executablePath}"`,
      workingDirectory: ensh.workingDirectory,
    };
    const options = { portProbe: async () => ({ available: true }) };
    const noProcesses = makeProcessManager(repository, {
      ...options,
      processInspector: async () => [],
    });
    const bothIdle = await noProcesses.getStartAssessments([pz, ensh]);
    expect(bothIdle.get(pz.id)?.blockers).toEqual([]);
    expect(bothIdle.get(ensh.id)?.blockers).toEqual([]);
    const withPzRunning = makeProcessManager(repository, {
      ...options,
      processInspector: async () => [pzProcess],
    });
    const enshWhilePzRuns = (await withPzRunning.getStartAssessments([ensh])).get(ensh.id)!;
    expect(enshWhilePzRuns.blockers.join(" ")).not.toContain("pode corresponder");
    expect(enshWhilePzRuns.blockers.join(" ")).not.toContain("servidor cadastrado");
    const pzOwnAssessment = (await withPzRunning.getStartAssessments([pz])).get(pz.id)!;
    expect(pzOwnAssessment.blockers.join(" ")).toContain("pode corresponder");

    const withEnshRunning = makeProcessManager(repository, {
      ...options,
      processInspector: async () => [enshProcess],
    });
    const pzWhileEnshRuns = (await withEnshRunning.getStartAssessments([pz])).get(pz.id)!;
    expect(pzWhileEnshRuns.blockers.join(" ")).not.toContain("processo 9002");
    expect(pzWhileEnshRuns.blockers.join(" ")).not.toContain("servidor cadastrado");
    const enshOwnAssessment = (await withEnshRunning.getStartAssessments([ensh])).get(ensh.id)!;
    expect(enshOwnAssessment.blockers.join(" ")).toContain("processo 9002 corresponde");
  });
});
