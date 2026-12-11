import { afterEach, describe, expect, it, vi } from "vitest";
import { IdleShutdownService } from "../src/services/idle-shutdown.js";

const server = {
  id: "pz-test",
  name: "PZ test",
  state: "ONLINE",
  autoShutdownAfterMinutes: 10,
  shutdownWarningMinutes: 5,
  startupGraceMinutes: 1,
};

function fixture(responses: (string[] | null)[]) {
  const repository = {
    list: () => [server],
    lastSession: () => ({ startedAt: new Date(Date.now() - 2 * 60_000).toISOString(), stoppedAt: null }),
  };
  const processes = {
    isManaged: () => true,
    getPlayers: vi.fn(async () => responses.shift() ?? null),
    stop: vi.fn(async () => undefined),
  };
  const notices: string[] = [];
  const service = new IdleShutdownService(repository as never, processes as never, async (message) => {
    notices.push(message);
  });
  return { service, processes, notices };
}

afterEach(() => vi.useRealTimers());

describe("safe idle shutdown", () => {
  it("does not treat failed player queries as an empty server", async () => {
    vi.useFakeTimers();
    const { service, processes, notices } = fixture([null, null]);
    await service.tick();
    vi.advanceTimersByTime(20 * 60_000);
    await service.tick();
    expect(processes.stop).not.toHaveBeenCalled();
    expect(notices).toHaveLength(0);
  });

  it("warns and rechecks players before stopping an empty server", async () => {
    vi.useFakeTimers();
    const { service, processes, notices } = fixture([[], [], [], []]);
    await service.tick();
    vi.advanceTimersByTime(5 * 60_000);
    await service.tick();
    expect(notices).toHaveLength(1);
    expect(processes.stop).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5 * 60_000);
    await service.tick();
    expect(processes.getPlayers).toHaveBeenCalledTimes(4);
    expect(processes.stop).toHaveBeenCalledOnce();
    expect(notices).toHaveLength(2);
  });

  it("cancels the idle timer when a player appears", async () => {
    vi.useFakeTimers();
    const { service, processes } = fixture([[], ["alice"], []]);
    await service.tick();
    vi.advanceTimersByTime(9 * 60_000);
    await service.tick();
    await service.tick();
    expect(processes.stop).not.toHaveBeenCalled();
  });
});
