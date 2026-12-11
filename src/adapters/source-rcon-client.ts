import { createConnection } from "node:net";

export class SourceRconClient {
  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly password: string,
    private readonly timeoutMs = 3500,
  ) {}

  execute(command: string): Promise<string> {
    if (!command || command.length > 1024 || /[\0\r\n]/.test(command)) throw new Error("Comando RCON inválido.");
    return new Promise((resolve, reject) => {
      const socket = createConnection({ host: this.host, port: this.port });
      let buffer = Buffer.alloc(0);
      let authenticated = false;
      let commandSent = false;
      let settled = false;
      const finish = (error?: Error, result?: string) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (error) reject(error);
        else resolve(result ?? "");
      };
      socket.setTimeout(this.timeoutMs, () => finish(new Error("Tempo limite da comunicação RCON.")));
      socket.once("error", (error) => {
        if (authenticated && commandSent) finish(undefined, "");
        else finish(new Error(`Falha na comunicação RCON: ${error.message}`));
      });
      socket.once("close", () => {
        if (authenticated && commandSent) finish(undefined, "");
        else finish(new Error("Conexão RCON encerrada antes da resposta."));
      });
      socket.once("connect", () => socket.write(this.packet(1, 3, this.password)));
      socket.on("data", (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 4) {
          const packetLength = buffer.readInt32LE(0);
          if (packetLength < 10 || packetLength > 4096) return finish(new Error("Resposta RCON inválida."));
          if (buffer.length < packetLength + 4) return;
          const frame = buffer.subarray(4, packetLength + 4);
          buffer = buffer.subarray(packetLength + 4);
          const requestId = frame.readInt32LE(0);
          const packetType = frame.readInt32LE(4);
          const body = frame.subarray(8, frame.length - 2).toString("utf8");

          if (!authenticated) {
            if (requestId === -1) return finish(new Error("Autenticação RCON recusada."));
            if (requestId === 1 && packetType === 2) {
              authenticated = true;
              commandSent = true;
              socket.write(this.packet(2, 2, command));
            }
            continue;
          }
          if (requestId === 2 && packetType === 0) return finish(undefined, body);
        }
      });
    });
  }

  private packet(requestId: number, type: number, body: string): Buffer {
    const encoded = Buffer.from(body, "utf8");
    const packet = Buffer.alloc(encoded.length + 14);
    packet.writeInt32LE(encoded.length + 10, 0);
    packet.writeInt32LE(requestId, 4);
    packet.writeInt32LE(type, 8);
    encoded.copy(packet, 12);
    packet[12 + encoded.length] = 0;
    packet[13 + encoded.length] = 0;
    return packet;
  }
}
