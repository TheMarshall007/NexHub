import type { GameAdapter } from "./game-adapter.js";
import { Socket } from "node:net";
import type { ServerConfig } from "../domain/server.js";

export class GenericGameAdapter implements GameAdapter {
  readonly type = "generic";
  capabilitiesFor(config: ServerConfig) {
    return {
      playerList: false,
      playerCount: false,
      gracefulShutdown: Boolean(config.shutdownInput),
      readinessProbe: config.monitoringPort !== undefined,
      rcon: false,
    } as const;
  }

  async checkReadiness(config: ServerConfig) {
    const port = config.monitoringPort;
    if (port === undefined)
      return {
        ready: false,
        source: "unknown" as const,
        detail:
          "Porta de monitoramento TCP não configurada; o processo permanece como RUNNING, sem confirmação ONLINE.",
      };
    return new Promise<{ ready: boolean; source: "tcp"; detail?: string }>((resolve) => {
      const socket = new Socket();
      const timer = setTimeout(() => {
        socket.destroy();
        resolve({ ready: false, source: "tcp", detail: "Tempo limite da verificação TCP." });
      }, 1500);
      socket.once("connect", () => {
        clearTimeout(timer);
        socket.destroy();
        resolve({ ready: true, source: "tcp" });
      });
      socket.once("error", () => {
        clearTimeout(timer);
        resolve({ ready: false, source: "tcp", detail: "A porta não aceitou conexão TCP." });
      });
      socket.connect(port, config.host);
    });
  }

  async getPlayers(_config: ServerConfig): Promise<null> {
    return null;
  }

  async getPlayerCount(_config: ServerConfig): Promise<null> {
    return null;
  }

  async shutdown(_config: ServerConfig): Promise<boolean> {
    return Boolean(_config.shutdownInput);
  }
}
