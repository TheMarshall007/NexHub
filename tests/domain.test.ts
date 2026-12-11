import { describe, expect, it } from "vitest";
import { canTransition, assertTransition } from "../src/domain/state-machine.js";
import { serverConfigSchema } from "../src/domain/server.js";

describe("server state machine", () => {
  it("permits expected startup and shutdown transitions", () => {
    expect(canTransition("OFFLINE", "STARTING")).toBe(true);
    expect(canTransition("STARTING", "ONLINE")).toBe(true);
    expect(canTransition("ONLINE", "STOPPING")).toBe(true);
    expect(canTransition("OFFLINE", "ONLINE")).toBe(false);
  });

  it("rejects impossible state transitions", () => {
    expect(() => assertTransition("OFFLINE", "ONLINE")).toThrow("Transição de estado inválida");
  });
});

describe("server configuration", () => {
  it("validates local server records and defaults", () => {
    const result = serverConfigSchema.parse({
      id: "pz-main",
      name: "Project Zomboid",
      game: "Project Zomboid",
      adapter: "project-zomboid",
      executablePath: "C:\\servers\\start.exe",
      workingDirectory: "C:\\servers",
    });
    expect(result.args).toEqual([]);
    expect(result.estimatedRamMb).toBe(1024);
    expect(result.startupTimeoutSeconds).toBe(180);
  });

  it("rejects invalid identifiers", () => {
    expect(() =>
      serverConfigSchema.parse({
        id: "../../cmd",
        name: "bad",
        game: "bad",
        adapter: "generic",
        executablePath: "x",
        workingDirectory: "x",
      }),
    ).toThrow();
  });
});
