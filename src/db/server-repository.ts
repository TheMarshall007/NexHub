import type Database from "better-sqlite3";
import { serverConfigSchema, serverStateSchema, type ServerConfig, type ServerRecord } from "../domain/server.js";

type DbRow = {
  id: string;
  name: string;
  game: string;
  adapter: "generic" | "project-zomboid";
  description: string;
  executable_path: string;
  working_directory: string;
  args_json: string;
  host: string;
  public_host: string | null;
  port: number | null;
  max_players: number | null;
  estimated_ram_mb: number;
  rcon_port: number | null;
  rcon_password_env: string | null;
  environment_json: string;
  startup_timeout_seconds: number;
  shutdown_input: string | null;
  shutdown_timeout_seconds: number;
  auto_shutdown_after_minutes: number | null;
  shutdown_warning_minutes: number;
  startup_grace_minutes: number;
  enabled: number;
  state: string;
  created_at: string;
  updated_at: string;
};

function mapRow(row: DbRow): ServerRecord {
  const config = serverConfigSchema.parse({
    id: row.id,
    name: row.name,
    game: row.game,
    adapter: row.adapter,
    description: row.description,
    executablePath: row.executable_path,
    workingDirectory: row.working_directory,
    args: JSON.parse(row.args_json) as string[],
    environmentReferences: JSON.parse(row.environment_json) as Record<string, string>,
    host: row.host,
    ...(row.public_host === null ? {} : { publicHost: row.public_host }),
    ...(row.port === null ? {} : { port: row.port }),
    ...(row.max_players === null ? {} : { maxPlayers: row.max_players }),
    estimatedRamMb: row.estimated_ram_mb,
    ...(row.rcon_port === null ? {} : { rconPort: row.rcon_port }),
    ...(row.rcon_password_env === null ? {} : { rconPasswordEnv: row.rcon_password_env }),
    startupTimeoutSeconds: row.startup_timeout_seconds,
    ...(row.shutdown_input === null ? {} : { shutdownInput: row.shutdown_input }),
    shutdownTimeoutSeconds: row.shutdown_timeout_seconds,
    ...(row.auto_shutdown_after_minutes === null ? {} : { autoShutdownAfterMinutes: row.auto_shutdown_after_minutes }),
    shutdownWarningMinutes: row.shutdown_warning_minutes,
    startupGraceMinutes: row.startup_grace_minutes,
    enabled: row.enabled === 1,
  });
  return { ...config, state: serverStateSchema.parse(row.state), createdAt: row.created_at, updatedAt: row.updated_at };
}

export class ServerRepository {
  constructor(private readonly database: Database.Database) {}

  list(): ServerRecord[] {
    return (this.database.prepare("SELECT * FROM servers ORDER BY name COLLATE NOCASE").all() as DbRow[]).map(mapRow);
  }

  get(id: string): ServerRecord | undefined {
    const row = this.database.prepare("SELECT * FROM servers WHERE id = ?").get(id) as DbRow | undefined;
    return row ? mapRow(row) : undefined;
  }

  add(input: ServerConfig): void {
    const server = serverConfigSchema.parse(input);
    const now = new Date().toISOString();
    this.database
      .prepare(
        `
      INSERT INTO servers (
        id, name, game, adapter, description, executable_path, working_directory,
        args_json, host, public_host, port, max_players, estimated_ram_mb, rcon_port, rcon_password_env, environment_json, startup_timeout_seconds,
        shutdown_input, shutdown_timeout_seconds, auto_shutdown_after_minutes, shutdown_warning_minutes, startup_grace_minutes, enabled, state,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OFFLINE', ?, ?)
    `,
      )
      .run(
        server.id,
        server.name,
        server.game,
        server.adapter,
        server.description,
        server.executablePath,
        server.workingDirectory,
        JSON.stringify(server.args),
        server.host,
        server.publicHost ?? null,
        server.port ?? null,
        server.maxPlayers ?? null,
        server.estimatedRamMb,
        server.rconPort ?? null,
        server.rconPasswordEnv ?? null,
        JSON.stringify(server.environmentReferences),
        server.startupTimeoutSeconds,
        server.shutdownInput ?? null,
        server.shutdownTimeoutSeconds,
        server.autoShutdownAfterMinutes ?? null,
        server.shutdownWarningMinutes,
        server.startupGraceMinutes,
        server.enabled ? 1 : 0,
        now,
        now,
      );
  }

  addMany(inputs: readonly ServerConfig[]): void {
    const insert = this.database.transaction((servers: readonly ServerConfig[]) => {
      for (const server of servers) this.add(server);
    });
    insert(inputs);
  }

  update(input: ServerConfig): void {
    const server = serverConfigSchema.parse(input);
    const now = new Date().toISOString();
    const result = this.database
      .prepare(
        `
      UPDATE servers SET name = ?, game = ?, adapter = ?, description = ?, executable_path = ?, working_directory = ?,
        args_json = ?, host = ?, public_host = ?, port = ?, max_players = ?, estimated_ram_mb = ?, rcon_port = ?,
        rcon_password_env = ?, environment_json = ?, startup_timeout_seconds = ?, shutdown_input = ?,
        shutdown_timeout_seconds = ?, auto_shutdown_after_minutes = ?, shutdown_warning_minutes = ?,
        startup_grace_minutes = ?, enabled = ?, updated_at = ? WHERE id = ?
    `,
      )
      .run(
        server.name,
        server.game,
        server.adapter,
        server.description,
        server.executablePath,
        server.workingDirectory,
        JSON.stringify(server.args),
        server.host,
        server.publicHost ?? null,
        server.port ?? null,
        server.maxPlayers ?? null,
        server.estimatedRamMb,
        server.rconPort ?? null,
        server.rconPasswordEnv ?? null,
        JSON.stringify(server.environmentReferences),
        server.startupTimeoutSeconds,
        server.shutdownInput ?? null,
        server.shutdownTimeoutSeconds,
        server.autoShutdownAfterMinutes ?? null,
        server.shutdownWarningMinutes,
        server.startupGraceMinutes,
        server.enabled ? 1 : 0,
        now,
        server.id,
      );
    if (result.changes !== 1) throw new Error(`Servidor não encontrado: ${server.id}`);
  }

  setState(id: string, state: ServerRecord["state"]): void {
    this.database
      .prepare("UPDATE servers SET state = ?, updated_at = ? WHERE id = ?")
      .run(state, new Date().toISOString(), id);
  }

  markUnknownAfterRestart(): void {
    this.database
      .prepare("UPDATE servers SET state = 'UNKNOWN', updated_at = ? WHERE state NOT IN ('OFFLINE', 'MAINTENANCE')")
      .run(new Date().toISOString());
  }

  remove(id: string): boolean {
    return this.database.prepare("DELETE FROM servers WHERE id = ?").run(id).changes > 0;
  }

  audit(action: string, serverId: string | null, actorId: string | null, details: Record<string, unknown> = {}): void {
    this.database
      .prepare(
        `
      INSERT INTO audit_log(occurred_at, actor_id, action, server_id, details_json)
      VALUES (?, ?, ?, ?, ?)
    `,
      )
      .run(new Date().toISOString(), actorId, action, serverId, JSON.stringify(details));
  }

  getPanel(): { guildId: string; channelId: string; messageId: string | null } | undefined {
    const row = this.database
      .prepare("SELECT guild_id, channel_id, message_id FROM discord_panel WHERE singleton = 1")
      .get() as { guild_id: string; channel_id: string; message_id: string | null } | undefined;
    return row ? { guildId: row.guild_id, channelId: row.channel_id, messageId: row.message_id } : undefined;
  }

  setPanel(guildId: string, channelId: string, messageId: string | null): void {
    this.database
      .prepare(
        `
      INSERT INTO discord_panel(singleton, guild_id, channel_id, message_id, updated_at)
      VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(singleton) DO UPDATE SET guild_id = excluded.guild_id,
        channel_id = excluded.channel_id, message_id = excluded.message_id, updated_at = excluded.updated_at
    `,
      )
      .run(guildId, channelId, messageId, new Date().toISOString());
  }

  startSession(serverId: string, reason: string): number {
    const result = this.database
      .prepare("INSERT INTO server_sessions(server_id, started_at, start_reason) VALUES (?, ?, ?)")
      .run(serverId, new Date().toISOString(), reason);
    return Number(result.lastInsertRowid);
  }

  finishSession(sessionId: number, exitCode: number | null): void {
    this.database
      .prepare("UPDATE server_sessions SET stopped_at = ?, exit_code = ? WHERE id = ?")
      .run(new Date().toISOString(), exitCode, sessionId);
  }

  lastSession(serverId: string): { startedAt: string; stoppedAt: string | null } | undefined {
    const row = this.database
      .prepare("SELECT started_at, stopped_at FROM server_sessions WHERE server_id = ? ORDER BY id DESC LIMIT 1")
      .get(serverId) as { started_at: string; stopped_at: string | null } | undefined;
    return row ? { startedAt: row.started_at, stoppedAt: row.stopped_at } : undefined;
  }
}
