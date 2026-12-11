import dgram from "node:dgram";

const A2S_INFO = Buffer.from([0xff, 0xff, 0xff, 0xff, 0x54, ...Buffer.from("Source Engine Query\0")]);
const A2S_PLAYER = Buffer.from([0xff, 0xff, 0xff, 0xff, 0x55, 0xff, 0xff, 0xff, 0xff]);

export interface SteamServerInfo {
  name: string;
  players: number;
  maxPlayers: number;
}
export interface SteamPlayer {
  name: string;
  score: number;
  durationSeconds: number;
}

function cstring(packet: Buffer, offset: number): { value: string; next: number } {
  const end = packet.indexOf(0, offset);
  if (end < 0) throw new Error("Malformed A2S string");
  return { value: packet.toString("utf8", offset, end), next: end + 1 };
}

function payload(packet: Buffer): Buffer {
  if (packet.length < 6 || packet.readInt32LE(0) !== -1) throw new Error("Unsupported A2S packet");
  if (packet[4] === 0x41) throw new Error("A2S challenge received; retry with challenge");
  if (packet[4] !== 0x49) throw new Error("Unexpected A2S_INFO response");
  return packet.subarray(5);
}

export function parseA2SInfo(packet: Buffer): SteamServerInfo {
  const p = payload(packet);
  if (p.length < 6) throw new Error("Truncated A2S_INFO response");
  let i = 1;
  const name = cstring(p, i);
  i = name.next;
  i = cstring(p, i).next;
  i = cstring(p, i).next;
  i = cstring(p, i).next;
  i += 2; // app ID
  if (i + 2 > p.length) throw new Error("Truncated A2S_INFO player count");
  return { name: name.value, players: p[i]!, maxPlayers: p[i + 1]! };
}

export function parseA2SPlayers(packet: Buffer): SteamPlayer[] {
  if (packet.length < 6 || packet.readInt32LE(0) !== -1 || packet[4] !== 0x44)
    throw new Error("Unexpected A2S_PLAYER response");
  const count = packet[5]!;
  const players: SteamPlayer[] = [];
  let i = 6;
  for (let n = 0; n < count; n++) {
    if (i >= packet.length) throw new Error("Truncated A2S_PLAYER response");
    const index = packet[i++]!;
    const name = cstring(packet, i);
    i = name.next;
    if (i + 8 > packet.length) throw new Error("Truncated A2S_PLAYER fields");
    players.push({
      name: name.value || `Player ${index + 1}`,
      score: packet.readInt32LE(i),
      durationSeconds: packet.readFloatLE(i + 4),
    });
    i += 8;
  }
  return players;
}

export class SteamServerQuery {
  constructor(private readonly timeoutMs = 1200) {}
  private request(host: string, port: number, body: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const socket = dgram.createSocket("udp4");
      const timer = setTimeout(() => finish(new Error("Steam query timed out")), this.timeoutMs);
      const finish = (error?: Error, packet?: Buffer) => {
        clearTimeout(timer);
        socket.close();
        error ? reject(error) : resolve(packet!);
      };
      socket.once("error", finish);
      socket.once("message", (packet) => finish(undefined, packet));
      socket.send(body, port, host, (error) => {
        if (error) finish(error);
      });
    });
  }
  async info(host: string, port: number): Promise<SteamServerInfo> {
    const response = await this.request(host, port, A2S_INFO);
    if (response.length >= 9 && response.readInt32LE(0) === -1 && response[4] === 0x41)
      return parseA2SInfo(await this.request(host, port, Buffer.concat([A2S_INFO, response.subarray(5, 9)])));
    return parseA2SInfo(response);
  }
  async players(host: string, port: number): Promise<SteamPlayer[]> {
    const response = await this.request(host, port, A2S_PLAYER);
    if (response.length >= 9 && response.readInt32LE(0) === -1 && response[4] === 0x41)
      return parseA2SPlayers(
        await this.request(host, port, Buffer.concat([A2S_PLAYER.subarray(0, 5), response.subarray(5, 9)])),
      );
    return parseA2SPlayers(response);
  }
}
