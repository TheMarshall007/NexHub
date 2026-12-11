import dgram from "node:dgram";
import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { probeLocalPort } from "../src/security/local-port.js";

const tcpServers: net.Server[] = [];
const udpSockets: dgram.Socket[] = [];

afterEach(async () => {
  await Promise.all(
    tcpServers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  await Promise.all(
    udpSockets.splice(0).map((socket) => new Promise<void>((resolve) => socket.close(() => resolve()))),
  );
});

describe("local port conflict checks", () => {
  it("detects a TCP bind conflict and releases a free probe", async () => {
    const server = net.createServer();
    tcpServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("TCP fixture did not bind.");
    await expect(probeLocalPort("tcp", address.port)).resolves.toMatchObject({ available: false });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    tcpServers.splice(tcpServers.indexOf(server), 1);
    await expect(probeLocalPort("tcp", address.port)).resolves.toEqual({ available: true });
  });

  it("detects a UDP bind conflict without treating occupancy as readiness", async () => {
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: false });
    udpSockets.push(socket);
    await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
    const address = socket.address();
    const result = await probeLocalPort("udp", address.port);
    expect(result).toMatchObject({ available: false });
    expect(result.reason).toContain("não que o jogo esteja pronto");
    await new Promise<void>((resolve) => socket.close(() => resolve()));
    udpSockets.splice(udpSockets.indexOf(socket), 1);
    await expect(probeLocalPort("udp", address.port)).resolves.toEqual({ available: true });
  });
});
