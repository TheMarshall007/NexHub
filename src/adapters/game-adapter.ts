import type { ServerConfig } from "../domain/server.js";

export interface AdapterCapabilities {
  playerList: boolean;
  playerCount: boolean;
  gracefulShutdown: boolean;
  readinessProbe: boolean;
  rcon: boolean;
}

export interface ReadinessResult {
  ready: boolean;
  source: "process" | "tcp" | "udp" | "rcon" | "log" | "unknown";
  detail?: string;
}

export interface GameAdapter {
  readonly type: string;
  capabilitiesFor(config: ServerConfig): AdapterCapabilities;
  checkReadiness(config: ServerConfig): Promise<ReadinessResult>;
  getPlayers(config: ServerConfig): Promise<string[] | null>;
  getPlayerCount(config: ServerConfig): Promise<number | null>;
  shutdown(config: ServerConfig, pid?: number): Promise<boolean>;
}
