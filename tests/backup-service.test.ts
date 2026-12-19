import path from "node:path";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { migrateDatabase } from "../src/db/database.js";
import { ServerRepository } from "../src/db/server-repository.js";
import { BackupService } from "../src/services/backup-service.js";
import { NotificationService } from "../src/services/notification-service.js";

const databases: Database.Database[] = [];
const folders: string[] = [];

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "nexhost-backup-test-"));
  folders.push(root);
  const saves = path.join(root, "saves");
  const data = path.join(root, "data");
  await mkdir(saves, { recursive: true });
  await writeFile(path.join(saves, "map.bin"), "fixture save");
  const database = new Database(":memory:");
  databases.push(database);
  migrateDatabase(database);
  const repository = new ServerRepository(database);
  repository.add({
    id: "world-test",
    name: "Test Server",
    game: "Fixture",
    adapter: "generic",
    executablePath: path.join(root, "server.exe"),
    workingDirectory: root,
    saveDirectory: saves,
    profiles: [
      {
        id: "world-main",
        name: "Main World",
        executablePath: path.join(root, "server.exe"),
        workingDirectory: root,
        saveDirectory: saves,
        args: [],
      },
    ],
  });
  let currentTime = new Date("2026-12-13T12:00:00.000Z");
  const createArchive = async (_source: string, archive: string) => {
    const bytes = Buffer.alloc(32);
    Buffer.from([0x50, 0x4b, 0x03, 0x04]).copy(bytes);
    await writeFile(archive, bytes);
  };
  const service = new BackupService(repository, {
    dataDirectory: data,
    allowedRoots: [root],
    createArchive,
    extractArchive: async (_archive, destination) => {
      await mkdir(destination, { recursive: true });
      await writeFile(path.join(destination, "map.bin"), "restored fixture save");
    },
    now: () => currentTime,
  });
  return {
    repository,
    service,
    saves,
    setTime: (time: Date) => {
      currentTime = time;
    },
  };
}

afterEach(async () => {
  for (const database of databases.splice(0)) database.close();
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

describe("save backups", () => {
  it("shows a Discord name and stable user ID for audit", async () => {
    const { repository, service } = await fixture();
    const notifications = new NotificationService(repository, service);
    notifications.rememberDiscordActor("user-123", "Marshall", "marshall007");
    notifications.event({
      action: "start",
      source: "discord",
      actor: "user-123",
      status: "pending",
      message: "Solicitação recebida.",
    });
    expect(repository.listNotifications()[0]?.actor).toBe("Marshall (@marshall007, ID: user-123)");
    notifications.close();
  });

  it("records a Discord player-list request as one completed notification", async () => {
    const { repository, service } = await fixture();
    const notifications = new NotificationService(repository, service);
    notifications.rememberDiscordActor("user-123", "Marshall", "marshall007");
    const operationId = notifications.beginHost("Consultar jogadores", "discord", "user-123", "Servidores online");
    notifications.finish(operationId, "success", "Consulta concluída.");
    expect(repository.listNotifications()).toMatchObject([
      {
        operationId,
        action: "Consultar jogadores",
        serverName: "Servidores online",
        actor: "Marshall (@marshall007, ID: user-123)",
        status: "success",
      },
    ]);
    notifications.close();
  });

  it("persists backup progress and its final result as one notification", async () => {
    const { repository, service } = await fixture();
    const notifications = new NotificationService(repository, service);
    try {
      await service.create("world-test", "world-main", "local-web");
      const [item] = repository.listNotifications();
      expect(item).toMatchObject({
        action: "Criar backup",
        serverName: "Test Server",
        profileName: "Main World",
        source: "web",
        actor: "Administrador local",
        status: "success",
        message: "Backup conclu\u00eddo.",
      });
    } finally {
      notifications.close();
    }
  });

  it("exposes a snapshot of each active operation to concurrent callers", async () => {
    const { service } = await fixture();
    let activeSnapshot: ReturnType<BackupService["getProgress"]>;
    const unsubscribe = service.subscribe((item) => {
      if (item.state === "running") activeSnapshot = service.getProgress(item.serverId);
    });
    await service.create("world-test", "world-main", "manager");
    unsubscribe();
    expect(activeSnapshot).toMatchObject({ action: "backup", profileId: "world-main", state: "running" });
    expect(service.getProgress("world-test")).toBeUndefined();
  });

  it("requires confirmed OFFLINE state and a save profile", async () => {
    const { repository, service } = await fixture();
    repository.setState("world-test", "RUNNING");
    await expect(service.create("world-test", "world-main", "manager")).rejects.toThrow("OFFLINE");
    repository.setState("world-test", "OFFLINE");
    await expect(service.create("world-test", "missing-world", "manager")).rejects.toThrow("não pertence");
  });

  it("enforces six hours per world and retains only the two newest backups", async () => {
    const { repository, service, setTime } = await fixture();
    const first = await service.create("world-test", "world-main", "manager");
    await expect(service.create("world-test", "world-main", "manager")).rejects.toThrow("recentemente");

    setTime(new Date("2026-12-13T18:00:00.000Z"));
    const second = await service.create("world-test", "world-main", "manager");
    expect(second.removedOlderBackups).toBe(0);

    setTime(new Date("2026-12-14T00:00:00.000Z"));
    const third = await service.create("world-test", "world-main", "manager");
    expect(third.removedOlderBackups).toBe(1);
    expect(repository.listBackups("world-main").map((backup) => backup.id)).toEqual([
      third.backup.id,
      second.backup.id,
    ]);
    await expect(readFile(first.backup.archivePath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(third.backup.archivePath)).toHaveLength(32);
  });

  it("uses per-world retention settings and applies reductions on the next backup", async () => {
    const { repository, service, setTime } = await fixture();
    expect(service.listProfileStates("world-test")[0]).toMatchObject({ maxBackups: 2, intervalHours: 6 });
    service.setPolicy("world-main", { maxBackups: 3, intervalHours: 0 });
    await service.create("world-test", "world-main", "manager");
    setTime(new Date("2026-12-13T12:01:00.000Z"));
    await service.create("world-test", "world-main", "manager");
    setTime(new Date("2026-12-13T12:02:00.000Z"));
    await service.create("world-test", "world-main", "manager");
    expect(repository.listBackups("world-main")).toHaveLength(3);

    service.setPolicy("world-main", { maxBackups: 2, intervalHours: 0 });
    expect(repository.listBackups("world-main")).toHaveLength(3);
    setTime(new Date("2026-12-13T12:03:00.000Z"));
    const next = await service.create("world-test", "world-main", "manager");
    expect(next.removedOlderBackups).toBe(2);
    expect(repository.listBackups("world-main")).toHaveLength(2);
  });

  it("keeps a one-time cooldown release after a failed backup and consumes it on success", async () => {
    const { repository, service, saves } = await fixture();
    await service.create("world-test", "world-main", "manager");
    service.grantCooldownBypass("world-main");
    const broken = new BackupService(repository, {
      dataDirectory: path.join(path.dirname(saves), "failed-data"),
      allowedRoots: [path.dirname(saves)],
      createArchive: async () => {
        throw new Error("archive failed");
      },
    });
    await expect(broken.create("world-test", "world-main", "manager")).rejects.toThrow("archive failed");
    expect(service.listProfileStates("world-test")[0].cooldownBypassAvailable).toBe(true);
    await service.create("world-test", "world-main", "manager");
    expect(service.listProfileStates("world-test")[0].cooldownBypassAvailable).toBe(false);
  });

  it("rejects policy values outside the supported range", async () => {
    const { service } = await fixture();
    expect(() => service.setPolicy("world-main", { maxBackups: 1, intervalHours: 6 })).toThrow("entre 2 e 50");
    expect(() => service.setPolicy("world-main", { maxBackups: 2, intervalHours: 169 })).toThrow("entre 0 e 168");
  });

  it("does not register a backup if archive creation fails", async () => {
    const { repository, saves } = await fixture();
    const broken = new BackupService(repository, {
      dataDirectory: path.join(path.dirname(saves), "failed-data"),
      allowedRoots: [path.dirname(saves)],
      createArchive: async () => {
        throw new Error("archive failed");
      },
    });
    await expect(broken.create("world-test", "world-main", "manager")).rejects.toThrow("archive failed");
    expect(repository.listBackups("world-main")).toEqual([]);
  });

  it("restores only while offline and creates a safety copy of the current save", async () => {
    const { repository, service, saves } = await fixture();
    const backup = await service.create("world-test", "world-main", "manager");
    repository.setState("world-test", "RUNNING");
    await expect(service.restore("world-test", backup.backup.id, "manager")).rejects.toThrow("OFFLINE");

    repository.setState("world-test", "OFFLINE");
    const restored = await service.restore("world-test", backup.backup.id, "manager");
    expect(await readFile(path.join(saves, "map.bin"), "utf8")).toBe("restored fixture save");
    expect(restored.safetyBackup?.kind).toBe("restore-safety");
    expect(repository.listBackups("world-main")).toHaveLength(2);
    expect(service.list("world-test").map((item) => item.kind)).toContain("restore-safety");
  });

  it("can restore without a persistent safety backup while preserving archive identity", async () => {
    const { repository, service, saves } = await fixture();
    const created = await service.create("world-test", "world-main", "manager", undefined, "Release before update");
    const originalArchive = repository.getBackup(created.backup.id);

    await writeFile(path.join(saves, "map.bin"), "current save to replace");
    const restored = await service.restore("world-test", created.backup.id, "manager", undefined, false);

    expect(restored.safetyBackup).toBeUndefined();
    expect(await readFile(path.join(saves, "map.bin"), "utf8")).toBe("restored fixture save");
    expect(repository.listBackups("world-main")).toHaveLength(1);
    expect(repository.getBackup(created.backup.id)).toMatchObject({
      archivePath: originalArchive?.archivePath,
      sha256: originalArchive?.sha256,
      displayName: "Release before update",
    });
  });

  it("renames a backup without changing its archive path or checksum", async () => {
    const { repository, service } = await fixture();
    const created = await service.create("world-test", "world-main", "manager");
    const original = repository.getBackup(created.backup.id)!;

    const renamed = service.rename("world-test", created.backup.id, "Before mods", "manager");
    expect(renamed.displayName).toBe("Before mods");
    expect(repository.getBackup(created.backup.id)).toMatchObject({
      archivePath: original.archivePath,
      sha256: original.sha256,
      displayName: "Before mods",
    });

    expect(service.rename("world-test", created.backup.id, null, "manager").displayName).toBeNull();
  });

  it("leaves the current save untouched when archive extraction fails", async () => {
    const { repository, service, saves } = await fixture();
    const backup = await service.create("world-test", "world-main", "manager");
    const failing = new BackupService(repository, {
      dataDirectory: path.join(path.dirname(saves), "data"),
      allowedRoots: [path.dirname(saves)],
      extractArchive: async () => {
        throw new Error("damaged archive");
      },
    });
    await expect(failing.restore("world-test", backup.backup.id, "manager")).rejects.toThrow("damaged archive");
    expect(await readFile(path.join(saves, "map.bin"), "utf8")).toBe("fixture save");
  });
});
