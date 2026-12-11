import type { GameAdapter } from "./game-adapter.js";
import type { ServerConfig } from "../domain/server.js";
import { SourceRconClient } from "./source-rcon-client.js";

/**
 * RCON uses the Source RCON wire protocol and remains optional per instance.
 * The local install has not enabled RCON yet, so these operations are not
 * available until a local secret variable and matching server configuration exist.
 */
export class ProjectZomboidAdapter implements GameAdapter {
  readonly type = "project-zomboid";
  capabilitiesFor(server: ServerConfig) {
    const enabled = this.client(server) !== undefined;
    return {
      playerList: enabled,
      playerCount: enabled,
      gracefulShutdown: enabled,
      readinessProbe: enabled,
      rcon: enabled,
    } as const;
  }

  async checkReadiness(config: ServerConfig) {
    const client = this.client(config);
    if (client) {
      const players = await this.getPlayers(config);
      return players === null
        ? { ready: false, source: "rcon" as const, detail: "A resposta do RCON não confirmou o estado do servidor." }
        : { ready: true, source: "rcon" as const };
    }
    return {
      ready: false,
      source: "unknown" as const,
      detail:
        "RCON autenticado não está configurado; o processo permanece como RUNNING, sem confirmação administrativa ONLINE.",
    };
  }

  async getPlayers(config: ServerConfig): Promise<string[] | null> {
    const client = this.client(config);
    if (!client) return null;
    try {
      const response = await client.execute("players");
      const header = response.match(/Players connected\s*\((\d+)\)\s*:?/i);
      if (!header) return null;
      const count = Number(header[1]);
      const remainder = response.slice((header.index ?? 0) + header[0].length).trim();
      if (count === 0) return [];
      const names = remainder
        .split(/\r?\n|,/)
        .map((value) => value.trim())
        .filter(Boolean);
      if (names.length !== count || names.some((name) => name.length > 64)) return null;
      return names;
    } catch {
      return null;
    }
  }

  async getPlayerCount(config: ServerConfig): Promise<number | null> {
    const players = await this.getPlayers(config);
    return players === null ? null : players.length;
  }

  async shutdown(config: ServerConfig): Promise<boolean> {
    const client = this.client(config);
    if (!client) return false;
    try {
      await client.execute("save");
      await client.execute("quit");
      return true;
    } catch {
      return false;
    }
  }

  private client(server: ServerConfig): SourceRconClient | undefined {
    const variable = server.rconPasswordEnv;
    const password = variable ? process.env[variable] : undefined;
    if (!server.rconPort || !variable || !password) return undefined;
    return new SourceRconClient("127.0.0.1", server.rconPort, password);
  }
}
