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
    expect(result.gameProtocol).toBe("udp");
  });

  it("migrates the legacy player port to a protocol-specific connection field", () => {
    const result = serverConfigSchema.parse({
      id: "pz-legacy",
      name: "Legacy PZ",
      game: "Project Zomboid",
      adapter: "project-zomboid",
      executablePath: "C:\\servers\\start.exe",
      workingDirectory: "C:\\servers",
      port: 16261,
      rconPort: 27015,
      rconPasswordEnv: "PZ_RCON_PASSWORD",
    });
    expect(result.gamePort).toBe(16261);
    expect(result.gameProtocol).toBe("udp");
    expect(result).not.toHaveProperty("port");
    expect(result.rconPort).toBe(27015);
  });

  it("keeps player, monitor, and administrative ports distinct", () => {
    const result = serverConfigSchema.parse({
      id: "pz-split-ports",
      name: "PZ Split Ports",
      game: "Project Zomboid",
      adapter: "project-zomboid",
      executablePath: "C:\\servers\\start.exe",
      workingDirectory: "C:\\servers",
      gamePort: 16261,
      gameProtocol: "udp",
      monitoringPort: 16262,
      rconPort: 27015,
      rconPasswordEnv: "PZ_RCON_PASSWORD",
    });
    expect(result).toMatchObject({ gamePort: 16261, gameProtocol: "udp", monitoringPort: 16262, rconPort: 27015 });
  });

  it("does not allow one TCP port to be presented as both monitor and RCON", () => {
    expect(() =>
      serverConfigSchema.parse({
        id: "pz-duplicate-admin-port",
        name: "PZ duplicate admin port",
        game: "Project Zomboid",
        adapter: "project-zomboid",
        executablePath: "C:\\servers\\start.exe",
        workingDirectory: "C:\\servers",
        monitoringPort: 27015,
        rconPort: 27015,
        rconPasswordEnv: "PZ_RCON_PASSWORD",
      }),
    ).toThrow("diferente da porta administrativa RCON");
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
