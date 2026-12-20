import type Database from "better-sqlite3";
import { serverConfigSchema, serverStateSchema, type ServerConfig, type ServerRecord } from "../domain/server.js";

export interface ManagedProcessRecord {
  serverId: string;
  pid: number;
  configHash: string;
  startedAt: string;
  profileId: string;
}

export interface ServerBackupRecord {
  id: string;
  serverId: string;
  profileId: string;
  archivePath: string;
  createdAt: string;
  sizeBytes: number;
  sha256: string;
  kind?: "manual" | "restore-safety";
  displayName?: string | null;
  pinned?: boolean;
}

export interface ServerBackupSummary extends Omit<ServerBackupRecord, "archivePath"> {
  profileName: string;
  displayName: string | null;
}

export interface ServerReminderRecord {
  id: string;
  serverId: string;
  profileId: string | null;
  message: string;
  createdBy: string;
  createdAt: string;
  completedBy: string | null;
  completedAt: string | null;
}

export interface DiscordStartRequestRecord {
  id: string;
  serverId: string;
  profileId: string;
  requesterId: string;
  state: "pending" | "starting" | "online" | "failed" | "unconfirmed";
  reason: string | null;
  requestedAt: string;
  completedAt: string | null;
}

export type NotificationStatus = "pending" | "success" | "failed" | "unconfirmed" | "warning" | "info";
export type NotificationSource = "web" | "discord" | "system";
export interface NotificationRecord {
  id: number;
  operationId: string;
  serverId: string | null;
  serverName: string;
  profileName: string | null;
  action: string;
  source: NotificationSource;
  actor: string;
  status: NotificationStatus;
  message: string;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  readAt: string | null;
}

type DbRow = {
  id: string;
  name: string;
  game: string;
  adapter: "generic" | "project-zomboid" | "enshrouded";
  description: string;
  executable_path: string;
  working_directory: string;
  save_directory: string | null;
  log_directory: string | null;
  args_json: string;
  host: string;
  public_host: string | null;
  port: number | null;
  game_port: number | null;
  game_protocol: "tcp" | "udp";
  monitoring_port: number | null;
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
    ...(row.save_directory === null ? {} : { saveDirectory: row.save_directory }),
    ...(row.log_directory === null ? {} : { logDirectory: row.log_directory }),
    args: JSON.parse(row.args_json) as string[],
    environmentReferences: JSON.parse(row.environment_json) as Record<string, string>,
    host: row.host,
    ...(row.public_host === null ? {} : { publicHost: row.public_host }),
    ...(row.game_port === null && row.port === null ? {} : { gamePort: row.game_port ?? row.port! }),
    gameProtocol:
      row.game_protocol ?? (row.adapter === "project-zomboid" || row.adapter === "enshrouded" ? "udp" : "tcp"),
    ...(row.monitoring_port === null ? {} : { monitoringPort: row.monitoring_port }),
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
  return {
    ...config,
    state: serverStateSchema.parse(row.state),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class ServerRepository {
  constructor(private readonly database: Database.Database) {}

  createNotification(
    input: Omit<NotificationRecord, "id" | "createdAt" | "updatedAt" | "resolvedAt" | "readAt">,
  ): number {
    const now = new Date().toISOString();
    const terminal = input.status === "pending" ? null : now;
    const result = this.database
      .prepare(
        `
      INSERT INTO notifications(operation_id, server_id, server_name, profile_name, action, source, actor, status, message, created_at, updated_at, resolved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      )
      .run(
        input.operationId,
        input.serverId,
        input.serverName,
        input.profileName,
        input.action,
        input.source,
        input.actor,
        input.status,
        input.message.slice(0, 1000),
        now,
        now,
        terminal,
      );
    return Number(result.lastInsertRowid);
  }

  updateNotification(operationId: string, status: NotificationStatus, message: string): boolean {
    const now = new Date().toISOString();
    return (
      this.database
        .prepare(
          `
      UPDATE notifications SET status = ?, message = ?, updated_at = ?, resolved_at = CASE WHEN ? = 'pending' THEN NULL ELSE ? END
      WHERE operation_id = ?
    `,
        )
        .run(status, message.slice(0, 1000), now, status, now, operationId).changes === 1
    );
  }

  listNotifications(limit = 100, beforeId?: number): NotificationRecord[] {
    const rows = this.database
      .prepare(
        `
      SELECT * FROM notifications WHERE (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?
    `,
      )
      .all(beforeId ?? null, beforeId ?? null, Math.max(1, Math.min(100, limit))) as NotificationDbRow[];
    return rows.map(mapNotification);
  }

  listPendingNotifications(): NotificationRecord[] {
    return (
      this.database.prepare("SELECT * FROM notifications WHERE status = 'pending'").all() as NotificationDbRow[]
    ).map(mapNotification);
  }

  countUnreadNotifications(): number {
    return (
      this.database.prepare("SELECT COUNT(*) AS count FROM notifications WHERE read_at IS NULL").get() as {
        count: number;
      }
    ).count;
  }

  markNotificationRead(id: number): boolean {
    return (
      this.database
        .prepare("UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ?")
        .run(new Date().toISOString(), id).changes === 1
    );
  }

  markAllNotificationsRead(): number {
    return this.database
      .prepare("UPDATE notifications SET read_at = ? WHERE read_at IS NULL")
      .run(new Date().toISOString()).changes;
  }

  pruneNotifications(olderThan: Date): number {
    return this.database.prepare("DELETE FROM notifications WHERE created_at < ?").run(olderThan.toISOString()).changes;
  }

  list(): ServerRecord[] {
    return (this.database.prepare("SELECT * FROM servers ORDER BY name COLLATE NOCASE").all() as DbRow[]).map((row) =>
      this.withProfiles(mapRow(row)),
    );
  }

  private withProfiles(server: ServerRecord): ServerRecord {
    const profiles = this.database
      .prepare(
        `SELECT p.id, p.name, p.executable_path, p.working_directory, p.save_directory, p.args_json,
                p.last_restored_backup_id, COALESCE(b.display_name, p.last_restored_backup_name) AS last_restored_backup_name,
                p.last_restored_backup_created_at, p.last_restored_at
         FROM server_profiles p
         LEFT JOIN server_backups b ON b.id = p.last_restored_backup_id
         WHERE p.server_id = ? ORDER BY p.is_default DESC, p.name COLLATE NOCASE`,
      )
      .all(server.id) as {
      id: string;
      name: string;
      executable_path: string;
      working_directory: string;
      save_directory: string | null;
      args_json: string;
      last_restored_backup_id: string | null;
      last_restored_backup_name: string | null;
      last_restored_backup_created_at: string | null;
      last_restored_at: string | null;
    }[];
    if (profiles.length === 0) return server;
    const configured = serverConfigSchema.parse({
      ...server,
      profiles: profiles.map((profile) => ({
        id: profile.id,
        name: profile.name,
        executablePath: profile.executable_path,
        workingDirectory: profile.working_directory,
        ...(profile.save_directory === null ? {} : { saveDirectory: profile.save_directory }),
        args: JSON.parse(profile.args_json) as string[],
      })),
    });
    return {
      ...server,
      ...configured,
      profiles: configured.profiles.map((profile, index) => {
        const row = profiles[index]!;
        return {
          ...profile,
          ...(row.last_restored_backup_id && row.last_restored_backup_name && row.last_restored_backup_created_at && row.last_restored_at
            ? {
                restoreOrigin: {
                  backupId: row.last_restored_backup_id,
                  backupName: row.last_restored_backup_name,
                  backupCreatedAt: row.last_restored_backup_created_at,
                  restoredAt: row.last_restored_at,
                },
              }
            : {}),
        };
      }),
    } as ServerRecord;
  }

  setProfileRestoreOrigin(
    profileId: string,
    origin: { backupId: string; backupName: string; backupCreatedAt: string; restoredAt: string },
  ): void {
    const result = this.database
      .prepare(`
        UPDATE server_profiles
        SET last_restored_backup_id = ?, last_restored_backup_name = ?,
            last_restored_backup_created_at = ?, last_restored_at = ?
        WHERE id = ?
      `)
      .run(origin.backupId, origin.backupName, origin.backupCreatedAt, origin.restoredAt, profileId);
    if (result.changes !== 1) throw new Error("O mundo restaurado não foi encontrado para registrar sua origem.");
  }

  private saveProfiles(server: ServerConfig): void {
    const profiles = server.profiles;
    const existing = this.database.prepare("SELECT id FROM server_profiles WHERE server_id = ?").all(server.id) as {
      id: string;
    }[];
    const incoming = new Set(profiles.map((profile) => profile.id));
    const remove = existing.map((profile) => profile.id).filter((id) => !incoming.has(id));
    if (remove.length) {
      const placeholders = remove.map(() => "?").join(", ");
      const backups = this.database
        .prepare(`SELECT COUNT(*) AS count FROM server_backups WHERE profile_id IN (${placeholders})`)
        .get(...remove) as { count: number };
      if (backups.count > 0) throw new Error("Não é possível remover um mundo que ainda possui backups registrados.");
      this.database
        .prepare(`DELETE FROM server_profiles WHERE server_id = ? AND id IN (${placeholders})`)
        .run(server.id, ...remove);
    }
    this.database.prepare("UPDATE server_profiles SET is_default = 0 WHERE server_id = ?").run(server.id);
    const upsert = this.database.prepare(`
      INSERT INTO server_profiles (
        id, server_id, name, executable_path, working_directory, save_directory, args_json, is_default, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, executable_path = excluded.executable_path,
        working_directory = excluded.working_directory, save_directory = excluded.save_directory,
        args_json = excluded.args_json, is_default = excluded.is_default
    `);
    const now = new Date().toISOString();
    profiles.forEach((profile, index) => {
      const owner = this.database.prepare("SELECT server_id FROM server_profiles WHERE id = ?").get(profile.id) as
        { server_id: string } | undefined;
      if (owner && owner.server_id !== server.id)
        throw new Error("O ID de perfil informado pertence a outro servidor.");
      upsert.run(
        profile.id,
        server.id,
        profile.name,
        profile.executablePath,
        profile.workingDirectory,
        profile.saveDirectory ?? null,
        JSON.stringify(profile.args),
        index === 0 ? 1 : 0,
        now,
      );
    });
  }

  getSetting<T>(key: string): T | undefined {
    const row = this.database.prepare("SELECT value_json FROM settings WHERE key = ?").get(key) as
      { value_json: string } | undefined;
    return row ? (JSON.parse(row.value_json) as T) : undefined;
  }

  setSetting(key: string, value: unknown): void {
    this.database
      .prepare(
        `
      INSERT INTO settings(key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `,
      )
      .run(key, JSON.stringify(value), new Date().toISOString());
  }

  listAudit(limit = 100): {
    id: number;
    occurredAt: string;
    actorId: string | null;
    action: string;
    serverId: string | null;
    details: Record<string, unknown>;
  }[] {
    return (
      this.database
        .prepare(
          `
      SELECT id, occurred_at, actor_id, action, server_id, details_json
      FROM audit_log ORDER BY id DESC LIMIT ?
    `,
        )
        .all(Math.max(1, Math.min(500, Math.trunc(limit)))) as {
        id: number;
        occurred_at: string;
        actor_id: string | null;
        action: string;
        server_id: string | null;
        details_json: string;
      }[]
    ).map((row) => ({
      id: row.id,
      occurredAt: row.occurred_at,
      actorId: row.actor_id,
      action: row.action,
      serverId: row.server_id,
      details: JSON.parse(row.details_json) as Record<string, unknown>,
    }));
  }

  listSessions(limit = 100): {
    id: number;
    serverId: string;
    startedAt: string;
    stoppedAt: string | null;
    exitCode: number | null;
    startReason: string;
  }[] {
    return (
      this.database
        .prepare(
          `
      SELECT id, server_id, started_at, stopped_at, exit_code, start_reason
      FROM server_sessions ORDER BY id DESC LIMIT ?
    `,
        )
        .all(Math.max(1, Math.min(500, Math.trunc(limit)))) as {
        id: number;
        server_id: string;
        started_at: string;
        stopped_at: string | null;
        exit_code: number | null;
        start_reason: string;
      }[]
    ).map((row) => ({
      id: row.id,
      serverId: row.server_id,
      startedAt: row.started_at,
      stoppedAt: row.stopped_at,
      exitCode: row.exit_code,
      startReason: row.start_reason,
    }));
  }

  getMaintenance(serverId: string): { enabled: boolean; reason: string; updatedAt: string } | undefined {
    const row = this.database
      .prepare("SELECT enabled, reason, updated_at FROM maintenance WHERE server_id = ?")
      .get(serverId) as { enabled: number; reason: string; updated_at: string } | undefined;
    return row ? { enabled: row.enabled === 1, reason: row.reason, updatedAt: row.updated_at } : undefined;
  }

  setMaintenance(serverId: string, enabled: boolean, reason: string): void {
    this.database
      .prepare(
        `
      INSERT INTO maintenance(server_id, enabled, reason, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(server_id) DO UPDATE SET enabled = excluded.enabled, reason = excluded.reason, updated_at = excluded.updated_at
    `,
      )
      .run(serverId, enabled ? 1 : 0, reason, new Date().toISOString());
    this.setState(serverId, enabled ? "MAINTENANCE" : "OFFLINE");
  }

  get(id: string): ServerRecord | undefined {
    const row = this.database.prepare("SELECT * FROM servers WHERE id = ?").get(id) as DbRow | undefined;
    return row ? this.withProfiles(mapRow(row)) : undefined;
  }

  add(input: ServerConfig): void {
    const server = serverConfigSchema.parse(input);
    const now = new Date().toISOString();
    this.database.transaction(() => {
      this.database
        .prepare(
          `
      INSERT INTO servers (
        id, name, game, adapter, description, executable_path, working_directory, save_directory, log_directory,
        args_json, host, public_host, port, game_port, game_protocol, monitoring_port,
        max_players, estimated_ram_mb, rcon_port, rcon_password_env, environment_json, startup_timeout_seconds,
        shutdown_input, shutdown_timeout_seconds, auto_shutdown_after_minutes, shutdown_warning_minutes, startup_grace_minutes, enabled, state,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OFFLINE', ?, ?)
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
          server.saveDirectory ?? null,
          server.logDirectory ?? null,
          JSON.stringify(server.args),
          server.host,
          server.publicHost ?? null,
          server.gamePort ?? null,
          server.gamePort ?? null,
          server.gameProtocol,
          server.monitoringPort ?? null,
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
      this.saveProfiles(server);
    })();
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
    this.database.transaction(() => {
      const result = this.database
        .prepare(
          `
      UPDATE servers SET name = ?, game = ?, adapter = ?, description = ?, executable_path = ?, working_directory = ?, save_directory = ?, log_directory = ?,
        args_json = ?, host = ?, public_host = ?, port = ?, game_port = ?, game_protocol = ?, monitoring_port = ?,
        max_players = ?, estimated_ram_mb = ?, rcon_port = ?,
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
          server.saveDirectory ?? null,
          server.logDirectory ?? null,
          JSON.stringify(server.args),
          server.host,
          server.publicHost ?? null,
          server.gamePort ?? null,
          server.gamePort ?? null,
          server.gameProtocol,
          server.monitoringPort ?? null,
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
      this.saveProfiles(server);
    })();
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

  startSession(serverId: string, reason: string, profileId = `default-${serverId}`): number {
    const result = this.database
      .prepare("INSERT INTO server_sessions(server_id, started_at, start_reason, profile_id) VALUES (?, ?, ?, ?)")
      .run(serverId, new Date().toISOString(), reason, profileId);
    return Number(result.lastInsertRowid);
  }

  activeSessionId(serverId: string): number | undefined {
    const row = this.database
      .prepare("SELECT id FROM server_sessions WHERE server_id = ? AND stopped_at IS NULL ORDER BY id DESC LIMIT 1")
      .get(serverId) as { id: number } | undefined;
    return row?.id;
  }

  activeSessionProfileId(serverId: string): string | undefined {
    const row = this.database
      .prepare(
        "SELECT profile_id FROM server_sessions WHERE server_id = ? AND stopped_at IS NULL ORDER BY id DESC LIMIT 1",
      )
      .get(serverId) as { profile_id: string | null } | undefined;
    return row?.profile_id ?? undefined;
  }

  getManagedProcess(serverId: string): ManagedProcessRecord | undefined {
    const row = this.database
      .prepare("SELECT server_id, pid, config_hash, started_at, profile_id FROM managed_processes WHERE server_id = ?")
      .get(serverId) as
      | {
          server_id: string;
          pid: number;
          config_hash: string;
          started_at: string;
          profile_id: string | null;
        }
      | undefined;
    return row
      ? {
          serverId: row.server_id,
          pid: row.pid,
          configHash: row.config_hash,
          startedAt: row.started_at,
          profileId: row.profile_id ?? `default-${serverId}`,
        }
      : undefined;
  }

  listManagedProcesses(): ManagedProcessRecord[] {
    return (
      this.database
        .prepare("SELECT server_id, pid, config_hash, started_at, profile_id FROM managed_processes")
        .all() as {
        server_id: string;
        pid: number;
        config_hash: string;
        started_at: string;
        profile_id: string | null;
      }[]
    ).map((row) => ({
      serverId: row.server_id,
      pid: row.pid,
      configHash: row.config_hash,
      startedAt: row.started_at,
      profileId: row.profile_id ?? `default-${row.server_id}`,
    }));
  }

  setManagedProcess(
    serverId: string,
    pid: number,
    configHash: string,
    startedAt: string,
    profileId = `default-${serverId}`,
  ): void {
    this.database
      .prepare(
        `INSERT INTO managed_processes(server_id, pid, config_hash, started_at, profile_id) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(server_id) DO UPDATE SET pid = excluded.pid, config_hash = excluded.config_hash,
           started_at = excluded.started_at, profile_id = excluded.profile_id`,
      )
      .run(serverId, pid, configHash, startedAt, profileId);
  }

  listBackups(profileId: string): ServerBackupRecord[] {
    return (
      this.database
        .prepare(
          `SELECT id, server_id, profile_id, archive_path, created_at, size_bytes, sha256, kind, display_name, pinned
           FROM server_backups WHERE profile_id = ? ORDER BY created_at DESC, id DESC`,
        )
        .all(profileId) as {
        id: string;
        server_id: string;
        profile_id: string;
        archive_path: string;
        created_at: string;
        size_bytes: number;
        sha256: string;
        kind: "manual" | "restore-safety";
        display_name: string | null;
        pinned: number;
      }[]
    ).map((row) => ({
      id: row.id,
      serverId: row.server_id,
      profileId: row.profile_id,
      archivePath: row.archive_path,
      createdAt: row.created_at,
      sizeBytes: row.size_bytes,
      sha256: row.sha256,
      kind: row.kind,
      displayName: row.display_name,
      pinned: row.pinned === 1,
    }));
  }

  listServerBackups(serverId: string, profileId?: string): ServerBackupSummary[] {
    return (
      this.database
        .prepare(
          `SELECT b.id, b.server_id, b.profile_id, p.name AS profile_name, b.archive_path, b.created_at,
                  b.size_bytes, b.sha256, b.kind, b.display_name, b.pinned
           FROM server_backups b JOIN server_profiles p ON p.id = b.profile_id AND p.server_id = b.server_id
           WHERE b.server_id = ? AND (? IS NULL OR b.profile_id = ?)
           ORDER BY b.created_at DESC, b.id DESC`,
        )
        .all(serverId, profileId ?? null, profileId ?? null) as {
        id: string;
        server_id: string;
        profile_id: string;
        profile_name: string;
        archive_path: string;
        created_at: string;
        size_bytes: number;
        sha256: string;
        kind: "manual" | "restore-safety";
        display_name: string | null;
        pinned: number;
      }[]
    ).map((row) => ({
      id: row.id,
      serverId: row.server_id,
      profileId: row.profile_id,
      profileName: row.profile_name,
      archivePath: row.archive_path,
      createdAt: row.created_at,
      sizeBytes: row.size_bytes,
      sha256: row.sha256,
      kind: row.kind,
      displayName: row.display_name,
      pinned: row.pinned === 1,
    }));
  }

  getBackup(id: string): ServerBackupRecord | undefined {
    const row = this.database
      .prepare(
        "SELECT id, server_id, profile_id, archive_path, created_at, size_bytes, sha256, kind, display_name, pinned FROM server_backups WHERE id = ?",
      )
      .get(id) as
      | {
          id: string;
          server_id: string;
          profile_id: string;
          archive_path: string;
          created_at: string;
          size_bytes: number;
          sha256: string;
          kind: "manual" | "restore-safety";
          display_name: string | null;
          pinned: number;
        }
      | undefined;
    return row
      ? {
          id: row.id,
          serverId: row.server_id,
          profileId: row.profile_id,
          archivePath: row.archive_path,
          createdAt: row.created_at,
          sizeBytes: row.size_bytes,
          sha256: row.sha256,
          kind: row.kind,
          displayName: row.display_name,
          pinned: row.pinned === 1,
        }
      : undefined;
  }

  addBackup(backup: ServerBackupRecord): void {
    this.database
      .prepare(
        `INSERT INTO server_backups(id, server_id, profile_id, archive_path, created_at, size_bytes, sha256, kind, display_name, pinned)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        backup.id,
        backup.serverId,
        backup.profileId,
        backup.archivePath,
        backup.createdAt,
        backup.sizeBytes,
        backup.sha256,
        backup.kind ?? "manual",
        backup.displayName ?? null,
        backup.pinned ? 1 : 0,
      );
  }

  setBackupDisplayName(id: string, displayName: string | null): void {
    this.database.prepare("UPDATE server_backups SET display_name = ? WHERE id = ?").run(displayName, id);
  }

  setBackupPinned(id: string, pinned: boolean): void {
    const result = this.database.prepare("UPDATE server_backups SET pinned = ? WHERE id = ?").run(pinned ? 1 : 0, id);
    if (result.changes !== 1) throw new Error("Backup não encontrado.");
  }

  deleteBackup(id: string): void {
    const result = this.database.prepare("DELETE FROM server_backups WHERE id = ? AND pinned = 0").run(id);
    if (result.changes !== 1) throw new Error("Backup fixado não pode ser excluído. Destrave-o primeiro.");
  }

  addReminder(input: Pick<ServerReminderRecord, "id" | "serverId" | "profileId" | "message" | "createdBy">): void {
    this.database
      .prepare(
        "INSERT INTO server_reminders(id, server_id, profile_id, message, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(input.id, input.serverId, input.profileId, input.message.trim(), input.createdBy, new Date().toISOString());
  }

  listReminders(serverId?: string, includeCompleted = true): ServerReminderRecord[] {
    const rows = this.database
      .prepare(`
        SELECT id, server_id, profile_id, message, created_by, created_at, completed_by, completed_at
        FROM server_reminders
        WHERE (? IS NULL OR server_id = ?) AND (? = 1 OR completed_at IS NULL)
        ORDER BY completed_at IS NOT NULL, created_at DESC
      `)
      .all(serverId ?? null, serverId ?? null, includeCompleted ? 1 : 0) as {
      id: string;
      server_id: string;
      profile_id: string | null;
      message: string;
      created_by: string;
      created_at: string;
      completed_by: string | null;
      completed_at: string | null;
    }[];
    return rows.map((row) => ({
      id: row.id,
      serverId: row.server_id,
      profileId: row.profile_id,
      message: row.message,
      createdBy: row.created_by,
      createdAt: row.created_at,
      completedBy: row.completed_by,
      completedAt: row.completed_at,
    }));
  }

  pendingReminders(serverId: string, profileId?: string): ServerReminderRecord[] {
    return this.listReminders(serverId, false).filter((item) => !item.profileId || item.profileId === profileId);
  }

  completeReminder(id: string, actor: string): boolean {
    return this.database
      .prepare("UPDATE server_reminders SET completed_by = ?, completed_at = ? WHERE id = ? AND completed_at IS NULL")
      .run(actor, new Date().toISOString(), id).changes === 1;
  }

  hasBackups(serverId: string): boolean {
    const row = this.database.prepare("SELECT 1 FROM server_backups WHERE server_id = ? LIMIT 1").get(serverId);
    return row !== undefined;
  }

  createDiscordStartRequest(
    request: Pick<DiscordStartRequestRecord, "id" | "serverId" | "profileId" | "requesterId">,
  ): void {
    this.database
      .prepare(
        `INSERT INTO discord_start_requests
         (id, server_id, profile_id, requester_id, state, requested_at)
         VALUES (?, ?, ?, ?, 'pending', ?)`,
      )
      .run(request.id, request.serverId, request.profileId, request.requesterId, new Date().toISOString());
  }

  getPendingDiscordStartRequest(serverId: string): DiscordStartRequestRecord | undefined {
    const row = this.database
      .prepare(
        `SELECT id, server_id, profile_id, requester_id, state, reason, requested_at, completed_at
         FROM discord_start_requests WHERE server_id = ? AND state IN ('pending', 'starting', 'unconfirmed')
         ORDER BY requested_at DESC LIMIT 1`,
      )
      .get(serverId) as DiscordStartRequestRow | undefined;
    return row ? mapDiscordStartRequest(row) : undefined;
  }

  getDiscordStartRequest(id: string): DiscordStartRequestRecord | undefined {
    const row = this.database
      .prepare(
        "SELECT id, server_id, profile_id, requester_id, state, reason, requested_at, completed_at FROM discord_start_requests WHERE id = ?",
      )
      .get(id) as DiscordStartRequestRow | undefined;
    return row ? mapDiscordStartRequest(row) : undefined;
  }

  listPendingDiscordStartRequests(): DiscordStartRequestRecord[] {
    return (
      this.database
        .prepare(
          `SELECT id, server_id, profile_id, requester_id, state, reason, requested_at, completed_at
           FROM discord_start_requests WHERE state IN ('pending', 'starting', 'unconfirmed') ORDER BY requested_at`,
        )
        .all() as DiscordStartRequestRow[]
    ).map(mapDiscordStartRequest);
  }

  markDiscordStartRequestStarting(id: string): boolean {
    return (
      this.database
        .prepare(
          "UPDATE discord_start_requests SET state = 'starting', reason = NULL WHERE id = ? AND state IN ('pending', 'unconfirmed')",
        )
        .run(id).changes === 1
    );
  }

  markDiscordStartRequestUnconfirmed(id: string, reason: string): boolean {
    return (
      this.database
        .prepare(
          "UPDATE discord_start_requests SET state = 'unconfirmed', reason = ? WHERE id = ? AND state IN ('pending', 'starting')",
        )
        .run(reason, id).changes === 1
    );
  }

  completeDiscordStartRequest(
    id: string,
    state: Extract<DiscordStartRequestRecord["state"], "online" | "failed" | "unconfirmed">,
    reason: string | null,
  ): boolean {
    return (
      this.database
        .prepare(
          `UPDATE discord_start_requests SET state = ?, reason = ?, completed_at = ?
         WHERE id = ? AND state IN ('pending', 'starting', 'unconfirmed')`,
        )
        .run(state, reason, new Date().toISOString(), id).changes === 1
    );
  }

  pruneDiscordStartRequests(olderThan: Date): number {
    return this.database
      .prepare("DELETE FROM discord_start_requests WHERE completed_at IS NOT NULL AND completed_at < ?")
      .run(olderThan.toISOString()).changes;
  }

  clearManagedProcess(serverId: string): void {
    this.database.prepare("DELETE FROM managed_processes WHERE server_id = ?").run(serverId);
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

type DiscordStartRequestRow = {
  id: string;
  server_id: string;
  profile_id: string;
  requester_id: string;
  state: DiscordStartRequestRecord["state"];
  reason: string | null;
  requested_at: string;
  completed_at: string | null;
};

type NotificationDbRow = {
  id: number;
  operation_id: string;
  server_id: string | null;
  server_name: string;
  profile_name: string | null;
  action: string;
  source: NotificationSource;
  actor: string;
  status: NotificationStatus;
  message: string;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  read_at: string | null;
};

function mapNotification(row: NotificationDbRow): NotificationRecord {
  return {
    id: row.id,
    operationId: row.operation_id,
    serverId: row.server_id,
    serverName: row.server_name,
    profileName: row.profile_name,
    action: row.action,
    source: row.source,
    actor: row.actor,
    status: row.status,
    message: row.message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at,
    readAt: row.read_at,
  };
}

function mapDiscordStartRequest(row: DiscordStartRequestRow): DiscordStartRequestRecord {
  return {
    id: row.id,
    serverId: row.server_id,
    profileId: row.profile_id,
    requesterId: row.requester_id,
    state: row.state,
    reason: row.reason,
    requestedAt: row.requested_at,
    completedAt: row.completed_at,
  };
}
