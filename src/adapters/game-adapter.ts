import type { ServerConfig } from "../domain/server.js";

export interface AdapterCapabilities {
  playerList: boolean;
  gracefulShutdown: boolean;
  readinessProbe: boolean;
  rcon: boolean;
}

export interface ReadinessResult {
  ready: boolean;
  source: "process" | "tcp" | "rcon" | "unknown";
  detail?: string;
}

export interface GameAdapter {
  readonly type: string;
  capabilitiesFor(config: ServerConfig): AdapterCapabilities;
  checkReadiness(config: ServerConfig): Promise<ReadinessResult>;
  getPlayers(config: ServerConfig): Promise<string[] | null>;
  shutdown(config: ServerConfig): Promise<boolean>;
}
