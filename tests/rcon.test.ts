import { createServer, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { SourceRconClient } from "../src/adapters/source-rcon-client.js";
import { ProjectZomboidAdapter } from "../src/adapters/project-zomboid-adapter.js";

const servers: ReturnType<typeof createServer>[] = [];

function packet(id: number, type: number, body: string): Buffer {
  const text = Buffer.from(body, "utf8");
  const frame = Buffer.alloc(text.length + 14);
  frame.writeInt32LE(text.length + 10, 0);
  frame.writeInt32LE(id, 4);
  frame.writeInt32LE(type, 8);
  text.copy(frame, 12);
  frame[12 + text.length] = 0;
  frame[13 + text.length] = 0;
  return frame;
}

async function mockRcon(response: string) {
  const server = createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.length < length + 4) return;
        const frame = buffer.subarray(4, length + 4);
        buffer = buffer.subarray(length + 4);
        const id = frame.readInt32LE(0);
        const type = frame.readInt32LE(4);
        if (type === 3) socket.write(packet(id, 2, ""));
        else if (type === 2) socket.write(packet(id, 0, response));
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Socket fixture não recebeu uma porta local.");
  return { server, port: address.port };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

describe("Project Zomboid RCON adapter", () => {
  it("authenticates and parses a player list from a fake local RCON server", async () => {
    const mock = await mockRcon("Players connected (2):\nAlice\nBob");
    const previous = process.env["SERVERDOCK_TEST_PZ_PASSWORD"];
    process.env["SERVERDOCK_TEST_PZ_PASSWORD"] = "fixture-password";
    const adapter = new ProjectZomboidAdapter();
    const server = {
      id: "pz-fixture",
      name: "PZ Fixture",
      game: "Project Zomboid",
      adapter: "project-zomboid" as const,
      description: "",
      executablePath: "C:\\fixture\\server.bat",
      workingDirectory: "C:\\fixture",
      args: [],
      host: "example.invalid",
      rconPort: mock.port,
      rconPasswordEnv: "SERVERDOCK_TEST_PZ_PASSWORD",
      estimatedRamMb: 1024,
      startupTimeoutSeconds: 10,
      enabled: true,
    };
    try {
      expect(adapter.capabilitiesFor(server).playerList).toBe(true);
      await expect(adapter.getPlayers(server)).resolves.toEqual(["Alice", "Bob"]);
      await expect(adapter.checkReadiness(server)).resolves.toMatchObject({ ready: true, source: "rcon" });
    } finally {
      if (previous === undefined) delete process.env["SERVERDOCK_TEST_PZ_PASSWORD"];
      else process.env["SERVERDOCK_TEST_PZ_PASSWORD"] = previous;
    }
  });

  it("treats authentication failure as unavailable data, not an empty server", async () => {
    const server = createServer((socket: Socket) => {
      socket.once("data", () => socket.write(packet(-1, 2, "")));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Socket fixture não recebeu uma porta local.");
    const previous = process.env["SERVERDOCK_TEST_PZ_PASSWORD"];
    process.env["SERVERDOCK_TEST_PZ_PASSWORD"] = "wrong-password";
    const adapter = new ProjectZomboidAdapter();
    const config = {
      id: "pz-fixture",
      name: "PZ Fixture",
      game: "Project Zomboid",
      adapter: "project-zomboid" as const,
      executablePath: "C:\\fixture\\server.bat",
      workingDirectory: "C:\\fixture",
      rconPort: address.port,
      rconPasswordEnv: "SERVERDOCK_TEST_PZ_PASSWORD",
    };
    try {
      await expect(adapter.getPlayers(config)).resolves.toBeNull();
      await expect(adapter.checkReadiness(config)).resolves.toMatchObject({ ready: false, source: "rcon" });
    } finally {
      if (previous === undefined) delete process.env["SERVERDOCK_TEST_PZ_PASSWORD"];
      else process.env["SERVERDOCK_TEST_PZ_PASSWORD"] = previous;
    }
  });
});
