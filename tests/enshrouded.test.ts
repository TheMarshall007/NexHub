import dgram from "node:dgram";
import { describe, expect, it } from "vitest";
import { parseEnshroudedConfig } from "../src/adapters/enshrouded-config.js";
import { parseA2SInfo, parseA2SPlayers, SteamServerQuery } from "../src/adapters/steam-query.js";
import {
  hasEnshroudedOnlineMarker,
  windowsConsoleLaunchCommand,
  windowsConsoleSignalScript,
} from "../src/adapters/enshrouded-adapter.js";
import { serverConfigSchema } from "../src/domain/server.js";

describe("Enshrouded configuration import", () => {
  it("imports safe fields and drops userGroups credentials", () => {
    const imported = parseEnshroudedConfig(
      JSON.stringify({
        name: "World",
        queryPort: 15637,
        slotCount: 8,
        saveDirectory: "./savegame",
        logDirectory: "./logs",
        userGroups: [{ name: "Admin", password: "secret" }],
      }),
      "C:/Games/Enshrouded",
      "C:/Games/Enshrouded/enshrouded_server.exe",
    );
    expect(imported).toMatchObject({ adapter: "enshrouded", gamePort: 15637, gameProtocol: "udp", maxPlayers: 8 });
    expect(imported.saveDirectory).toBe("C:/Games/Enshrouded/./savegame");
    expect(JSON.stringify(imported)).not.toContain("secret");
  });

  it("defaults Enshrouded to UDP and rejects TCP or idle shutdown without queryPort", () => {
    const base = {
      id: "enshrouded-1",
      name: "World",
      game: "Enshrouded",
      adapter: "enshrouded",
      executablePath: "C:/Game/enshrouded_server.exe",
      workingDirectory: "C:/Game",
      gamePort: 15637,
    };
    expect(serverConfigSchema.parse(base).gameProtocol).toBe("udp");
    expect(serverConfigSchema.safeParse({ ...base, gameProtocol: "tcp" }).success).toBe(false);
    expect(serverConfigSchema.safeParse({ ...base, gamePort: undefined, autoShutdownAfterMinutes: 30 }).success).toBe(
      false,
    );
  });
});

describe("Steam Server Query response parsers", () => {
  it("parses A2S_INFO server name and player counts", () => {
    const body = Buffer.concat([
      Buffer.from([0x49, 17]),
      Buffer.from("World\0map\0folder\0game\0"),
      Buffer.from([0x34, 0x08, 2, 8, 0]),
    ]);
    const packet = Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0xff]), body]);
    expect(parseA2SInfo(packet)).toEqual({ name: "World", players: 2, maxPlayers: 8 });
  });

  it("retries A2S_INFO with the returned challenge", async () => {
    const server = dgram.createSocket("udp4");
    await new Promise<void>((resolve) => server.bind(0, "127.0.0.1", resolve));
    const address = server.address();
    server.on("message", (request, remote) => {
      const response =
        request[4] === 0x54 && request.length < 29
          ? Buffer.from([0xff, 0xff, 0xff, 0xff, 0x41, 1, 2, 3, 4])
          : Buffer.concat([
              Buffer.from([0xff, 0xff, 0xff, 0xff, 0x49, 17]),
              Buffer.from("World\0map\0folder\0game\0"),
              Buffer.from([0x34, 0x08, 1, 8, 0]),
            ]);
      server.send(response, remote.port, remote.address);
    });
    try {
      await expect(new SteamServerQuery().info("127.0.0.1", address.port)).resolves.toMatchObject({
        name: "World",
        players: 1,
      });
    } finally {
      server.close();
    }
  });

  it("parses A2S_PLAYER names and refuses truncated packets", () => {
    const packet = Buffer.concat([
      Buffer.from([0xff, 0xff, 0xff, 0xff, 0x44, 1, 0]),
      Buffer.from("Alice\0"),
      Buffer.from([3, 0, 0, 0, 0, 0, 0x80, 0x3f]),
    ]);
    expect(parseA2SPlayers(packet)).toEqual([{ name: "Alice", score: 3, durationSeconds: 1 }]);
    expect(() => parseA2SPlayers(Buffer.from([0xff, 0xff, 0xff, 0xff, 0x44, 1]))).toThrow();
  });
});

describe("Enshrouded startup and shutdown signals", () => {
  it("recognizes both documented startup events", () => {
    expect(hasEnshroudedOnlineMarker("[Session] 'HostOnline' (up)!")).toBe(true);
    expect(hasEnshroudedOnlineMarker("finished transition from 'Lobby' to 'Host_Online'")).toBe(true);
    expect(hasEnshroudedOnlineMarker("server booting")).toBe(false);
  });

  it("builds a native console signal without writing Ctrl+C to stdin", () => {
    const script = windowsConsoleSignalScript(1234);
    expect(script).toContain("FreeConsole()");
    expect(script).toContain("AttachConsole(1234)");
    expect(script).toContain("GenerateConsoleCtrlEvent(1,0)");
    expect(script).toContain("HandlerRoutine");
    expect(script).toContain("IgnoreConsoleSignal");
    expect(script).toContain("AttachConsole failed:");
    expect(script).not.toContain("stdin");
    expect(() => windowsConsoleSignalScript(0)).toThrow();
  });

  it("launches Enshrouded in a separate minimized console and waits for exit", () => {
    const command = windowsConsoleLaunchCommand("C:\\Games\\enshrouded_server.exe", ["--world", "my world"]);
    expect(command.file.toLowerCase()).toMatch(/(?:cmd\.exe|cmd)$/);
    expect(command.verbatim).toBe(true);
    expect(command.args[0]).toBe("/d");
    expect(command.args[1]).toBe("/s");
    expect(command.args[3]).toContain('start "" /wait /min "C:\\Games\\enshrouded_server.exe" "--world" "my world"');
    expect(() => windowsConsoleLaunchCommand("C:\\Games\\server.exe", ["safe&bad"])).toThrow();
  });
});
