import { describe, expect, it } from "vitest";
import type { BackupProgress } from "../src/services/backup-service.js";
import { formatDuration, getProgressTiming } from "../src/domain/progress-timing.js";
import { followActiveProgress, formatBackupProgress } from "../src/services/operation-progress.js";

const progress = (overrides: Partial<BackupProgress> = {}): BackupProgress => ({
  operationId: "operation-1",
  serverId: "test-server",
  profileId: "world-main",
  profileName: "Mundo principal",
  action: "backup",
  state: "running",
  stage: "compressing",
  percent: 25,
  filesCompleted: 25,
  totalFiles: 100,
  bytesCompleted: 250,
  totalBytes: 1000,
  startedAt: new Date(Date.now() - 60_000).toISOString(),
  updatedAt: "update-1",
  message: "Compactando save",
  ...overrides,
});

describe("operation progress presentation", () => {
  it("shows elapsed time immediately and only estimates after enough time and progress", () => {
    const startedAt = new Date(0).toISOString();
    expect(getProgressTiming({ startedAt, percent: 4 }, 60_000)).toEqual({ elapsedSeconds: 60 });
    expect(getProgressTiming({ startedAt, percent: 10 }, 20_000)).toEqual({ elapsedSeconds: 20 });
    expect(getProgressTiming({ startedAt, percent: 25 }, 60_000)).toEqual({ elapsedSeconds: 60, estimatedRemainingSeconds: 180 });
    expect(formatDuration(180)).toBe("3 min");
    expect(formatBackupProgress(progress(), Date.now())).toContain("estimativa de");
    expect(formatBackupProgress(progress({ percent: 3 }), Date.now())).not.toContain("estimativa de");
  });

  it("does not expose absolute paths from a failed operation", () => {
    const message = formatBackupProgress(progress({ state: "failed", message: "Could not open C:\\Users\\host\\save\\world.db" }));
    expect(message).not.toContain("C:\\Users");
    expect(message).toContain("consulte os logs locais");
  });

  it("streams active progress to a waiting Discord response until the operation completes", async () => {
    let current = progress();
    const listeners = new Set<(item: BackupProgress) => void>();
    const source = {
      getProgress: (serverId: string) => serverId === current.serverId && current.state === "running" ? current : undefined,
      subscribe: (listener: (item: BackupProgress) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const sent: string[] = [];
    const waiting = followActiveProgress(source, current.serverId, async (message) => { sent.push(message); }, "Operação já ativa.", current, {
      pollIntervalMs: 5,
      timeoutMs: 1000,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    current = progress({ percent: 100, state: "complete", updatedAt: "update-2" });
    for (const listener of listeners) listener(current);
    await waiting;
    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(sent[0]).toContain("Operação já ativa.");
    expect(sent.at(-1)).toContain("A operação terminou");
    expect(listeners.size).toBe(0);
  });

  it("keeps the last successfully delivered snapshot when a Discord edit expires", async () => {
    const current = progress();
    const listeners = new Set<(item: BackupProgress) => void>();
    const source = {
      getProgress: () => current,
      subscribe: (listener: (item: BackupProgress) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    await expect(followActiveProgress(source, current.serverId, async () => { throw new Error("expired interaction"); }, "Bloqueado.", current))
      .resolves.toBe(true);
    expect(listeners.size).toBe(0);
  });
});
