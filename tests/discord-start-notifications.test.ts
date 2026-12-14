import { afterEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { migrateDatabase } from "../src/db/database.js";
import { ServerRepository } from "../src/db/server-repository.js";
import { DiscordStartNotificationService } from "../src/services/discord-start-notifications.js";
import type { ProcessManager } from "../src/services/process-manager.js";

const databases: Database[] = [];

function setup() {
  const database = new Database(":memory:");
  databases.push(database);
  migrateDatabase(database);
  const repository = new ServerRepository(database);
  repository.add({
    id: "notify-server",
    name: "Notification fixture",
    game: "Fixture",
    adapter: "generic",
    executablePath: "C:\\fake\\server.exe",
    workingDirectory: "C:\\fake",
  });
  const processManager = {
    subscribeStateChanges: vi.fn(() => () => undefined),
  } as unknown as ProcessManager;
  const sendDirectMessage = vi.fn(async () => undefined);
  const service = new DiscordStartNotificationService(repository, processManager, sendDirectMessage);
  return { repository, service, sendDirectMessage };
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("Discord server start notifications", () => {
  it("notifies the requester when the adapter confirms ONLINE", async () => {
    const { repository, service, sendDirectMessage } = setup();
    const reply = vi.fn(async () => undefined);
    const requestId = service.createRequest("notify-server", "default-notify-server", "user-1", reply);

    await service.handleServerState("notify-server", "STARTING");
    await service.handleServerState("notify-server", "RUNNING");
    await service.handleServerState("notify-server", "ONLINE");
    await service.handleServerState("notify-server", "ONLINE");

    expect(reply).toHaveBeenCalledTimes(2);
    expect(reply.mock.calls[0]?.[0]).toContain("ainda não foi confirmado ONLINE");
    expect(reply.mock.calls[1]?.[0]).toContain("Notification fixture");
    expect(repository.getDiscordStartRequest(requestId)?.state).toBe("online");
    expect(sendDirectMessage).not.toHaveBeenCalled();
  });

  it("falls back to a private message when the interaction reply expired", async () => {
    const { service, sendDirectMessage } = setup();
    const reply = vi.fn(async () => {
      throw new Error("Unknown interaction");
    });
    service.createRequest("notify-server", "default-notify-server", "user-2", reply);

    await service.handleServerState("notify-server", "STARTING");
    await service.handleServerState("notify-server", "ERROR");

    expect(reply).toHaveBeenCalledTimes(1);
    expect(sendDirectMessage).toHaveBeenCalledTimes(1);
    expect(sendDirectMessage.mock.calls[0]?.[0]).toBe("user-2");
    expect(sendDirectMessage.mock.calls[0]?.[1]).toContain("não chegou a ONLINE");
  });

  it("reports RUNNING without claiming that the game is ready after a restart", async () => {
    const { repository, service, sendDirectMessage } = setup();
    const requestId = service.createRequest("notify-server", "default-notify-server", "user-3");
    repository.setState("notify-server", "RUNNING");

    await service.reconcileRequest(requestId, true);

    expect(repository.getDiscordStartRequest(requestId)).toMatchObject({ state: "unconfirmed", completedAt: null });
    expect(sendDirectMessage).toHaveBeenCalledWith(
      "user-3",
      expect.stringContaining("RUNNING, mas ainda não foi confirmado ONLINE"),
    );
    repository.setState("notify-server", "ONLINE");
    await service.handleServerState("notify-server", "ONLINE");
    expect(repository.getDiscordStartRequest(requestId)).toMatchObject({
      state: "online",
      completedAt: expect.any(String),
    });
    expect(sendDirectMessage).toHaveBeenCalledTimes(2);
  });
});
