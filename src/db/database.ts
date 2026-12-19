import { mkdir } from "node:fs/promises";
import path from "node:path";
import Database from "better-sqlite3";
import { config } from "../config.js";

export async function openDatabase(
  filename = path.join(config.dataDir, "serverdock.sqlite"),
): Promise<Database.Database> {
  await mkdir(path.dirname(filename), { recursive: true });
  const database = new Database(filename);
  database.pragma("foreign_keys = ON");
  database.pragma("journal_mode = WAL");
  database.pragma("busy_timeout = 5000");
  return database;
}

export function migrateDatabase(database: Database.Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    ) STRICT;
  `);

  const hasMigration = (version: number) =>
    database.prepare("SELECT version FROM schema_migrations WHERE version = ?").get(version) !== undefined;
  if (!hasMigration(1)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      database.exec(`
      CREATE TABLE servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        game TEXT NOT NULL,
        adapter TEXT NOT NULL CHECK(adapter IN ('generic', 'project-zomboid', 'enshrouded')),
        description TEXT NOT NULL DEFAULT '',
        executable_path TEXT NOT NULL,
        working_directory TEXT NOT NULL,
        args_json TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER,
        max_players INTEGER,
        estimated_ram_mb INTEGER NOT NULL DEFAULT 1024,
        rcon_port INTEGER,
        rcon_password_env TEXT,
        startup_timeout_seconds INTEGER NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
        state TEXT NOT NULL DEFAULT 'OFFLINE',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX servers_enabled_idx ON servers(enabled, name);

      CREATE TABLE audit_log (
        id INTEGER PRIMARY KEY,
        occurred_at TEXT NOT NULL,
        actor_id TEXT,
        action TEXT NOT NULL,
        server_id TEXT REFERENCES servers(id) ON DELETE SET NULL,
        details_json TEXT NOT NULL DEFAULT '{}'
      ) STRICT;
      CREATE INDEX audit_log_time_idx ON audit_log(occurred_at DESC);

      CREATE TABLE server_sessions (
        id INTEGER PRIMARY KEY,
        server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
        started_at TEXT NOT NULL,
        stopped_at TEXT,
        exit_code INTEGER,
        start_reason TEXT NOT NULL
      ) STRICT;

      CREATE TABLE discord_panel (
        singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        message_id TEXT,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE maintenance (
        server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
        reason TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      ) STRICT;

      INSERT INTO schema_migrations(version, applied_at) VALUES (1, datetime('now'));
    `);
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(2)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      const columns = new Set(
        (database.prepare("PRAGMA table_info(servers)").all() as { name: string }[]).map((row) => row.name),
      );
      if (!columns.has("rcon_port")) database.exec("ALTER TABLE servers ADD COLUMN rcon_port INTEGER");
      if (!columns.has("rcon_password_env")) database.exec("ALTER TABLE servers ADD COLUMN rcon_password_env TEXT");
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (2, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(3)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      const columns = new Set(
        (database.prepare("PRAGMA table_info(servers)").all() as { name: string }[]).map((row) => row.name),
      );
      if (!columns.has("environment_json")) {
        database.exec("ALTER TABLE servers ADD COLUMN environment_json TEXT NOT NULL DEFAULT '{}'");
      }
      if (!columns.has("public_host")) database.exec("ALTER TABLE servers ADD COLUMN public_host TEXT");
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (3, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(4)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      const columns = new Set(
        (database.prepare("PRAGMA table_info(servers)").all() as { name: string }[]).map((row) => row.name),
      );
      const additions: [string, string][] = [
        ["shutdown_input", "TEXT"],
        ["shutdown_timeout_seconds", "INTEGER NOT NULL DEFAULT 30"],
        ["auto_shutdown_after_minutes", "INTEGER"],
        ["shutdown_warning_minutes", "INTEGER NOT NULL DEFAULT 5"],
        ["startup_grace_minutes", "INTEGER NOT NULL DEFAULT 10"],
      ];
      for (const [name, definition] of additions)
        if (!columns.has(name)) database.exec(`ALTER TABLE servers ADD COLUMN ${name} ${definition}`);
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (4, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(5)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      database.exec(`
        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT;
      `);
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (5, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(6)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      const columns = new Set(
        (database.prepare("PRAGMA table_info(servers)").all() as { name: string }[]).map((row) => row.name),
      );
      const additions: [string, string][] = [
        ["game_port", "INTEGER"],
        ["game_protocol", "TEXT NOT NULL DEFAULT 'tcp'"],
        ["monitoring_port", "INTEGER"],
      ];
      for (const [name, definition] of additions)
        if (!columns.has(name)) database.exec(`ALTER TABLE servers ADD COLUMN ${name} ${definition}`);
      database.exec(`
        UPDATE servers
        SET game_port = COALESCE(game_port, port),
            game_protocol = CASE WHEN adapter = 'project-zomboid' THEN 'udp' ELSE 'tcp' END,
            monitoring_port = COALESCE(
              monitoring_port,
              CASE WHEN adapter = 'generic' THEN port ELSE NULL END
            )
      `);
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (6, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(7)) {
    database.pragma("foreign_keys = OFF");
    database.pragma("legacy_alter_table = ON");
    database.exec("BEGIN IMMEDIATE;");
    try {
      const columns = new Set(
        (database.prepare("PRAGMA table_info(servers)").all() as { name: string }[]).map((row) => row.name),
      );
      if (!columns.has("save_directory")) database.exec("ALTER TABLE servers ADD COLUMN save_directory TEXT");
      if (!columns.has("log_directory")) database.exec("ALTER TABLE servers ADD COLUMN log_directory TEXT");
      const createSql = (
        database.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'servers'").get() as {
          sql: string;
        }
      ).sql;
      const relaxedSql = createSql
        .replace(/^CREATE TABLE servers/i, "CREATE TABLE servers_new")
        .replace(
          "adapter IN ('generic', 'project-zomboid')",
          "adapter IN ('generic', 'project-zomboid', 'enshrouded')",
        );
      database.exec("ALTER TABLE servers RENAME TO servers_old");
      database.exec(relaxedSql);
      const names = (database.prepare("PRAGMA table_info(servers_old)").all() as { name: string }[]).map(
        (row) => `"${row.name}"`,
      );
      const columnsSql = names.join(", ");
      database.exec(`INSERT INTO servers_new (${columnsSql}) SELECT ${columnsSql} FROM servers_old`);
      database.exec("DROP TABLE servers_old");
      database.exec("ALTER TABLE servers_new RENAME TO servers");
      if (names.includes('"enabled"'))
        database.exec("CREATE INDEX IF NOT EXISTS servers_enabled_idx ON servers(enabled, name)");
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (7, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
      database.pragma("legacy_alter_table = OFF");
      database.pragma("foreign_keys = ON");
    } catch (error) {
      database.exec("ROLLBACK;");
      database.pragma("legacy_alter_table = OFF");
      database.pragma("foreign_keys = ON");
      throw error;
    }
  }

  if (!hasMigration(8)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      database.exec(`
        CREATE TABLE managed_processes (
          server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
          pid INTEGER NOT NULL,
          config_hash TEXT NOT NULL,
          started_at TEXT NOT NULL
        ) STRICT;
      `);
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (8, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(9)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      database.exec(`
        CREATE TABLE server_profiles (
          id TEXT PRIMARY KEY,
          server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          executable_path TEXT NOT NULL,
          working_directory TEXT NOT NULL,
          save_directory TEXT,
          args_json TEXT NOT NULL DEFAULT '[]',
          is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0, 1)),
          created_at TEXT NOT NULL,
          UNIQUE(server_id, id),
          UNIQUE(server_id, name)
        ) STRICT;
        CREATE UNIQUE INDEX server_profiles_default_idx ON server_profiles(server_id) WHERE is_default = 1;
        INSERT INTO server_profiles (
          id, server_id, name, executable_path, working_directory, save_directory, args_json, is_default, created_at
        )
        SELECT 'default-' || id, id, name, executable_path, working_directory, save_directory, args_json, 1, created_at
        FROM servers;
      `);
      const processColumns = new Set(
        (database.prepare("PRAGMA table_info(managed_processes)").all() as { name: string }[]).map((row) => row.name),
      );
      if (!processColumns.has("profile_id")) {
        database.exec(
          "ALTER TABLE managed_processes ADD COLUMN profile_id TEXT REFERENCES server_profiles(id) ON DELETE SET NULL",
        );
      }
      database.exec(`
        UPDATE managed_processes SET profile_id = 'default-' || server_id WHERE profile_id IS NULL;
      `);
      const sessionColumns = new Set(
        (database.prepare("PRAGMA table_info(server_sessions)").all() as { name: string }[]).map((row) => row.name),
      );
      if (!sessionColumns.has("profile_id")) {
        database.exec(
          "ALTER TABLE server_sessions ADD COLUMN profile_id TEXT REFERENCES server_profiles(id) ON DELETE SET NULL",
        );
      }
      database.exec(`UPDATE server_sessions SET profile_id = 'default-' || server_id WHERE profile_id IS NULL`);
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (9, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(10)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      database.exec(`
        CREATE TABLE server_backups (
          id TEXT PRIMARY KEY,
          server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE RESTRICT,
          profile_id TEXT NOT NULL,
          archive_path TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL,
          size_bytes INTEGER NOT NULL CHECK(size_bytes > 0),
          sha256 TEXT NOT NULL,
          FOREIGN KEY (server_id, profile_id) REFERENCES server_profiles(server_id, id) ON DELETE RESTRICT
        ) STRICT;
        CREATE INDEX server_backups_profile_created_idx ON server_backups(profile_id, created_at DESC);
      `);
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (10, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(11)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      database.exec(`
        ALTER TABLE server_backups ADD COLUMN kind TEXT NOT NULL DEFAULT 'manual'
          CHECK(kind IN ('manual', 'restore-safety'));
      `);
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (11, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(12)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      database.exec(`
        CREATE TABLE discord_start_requests (
          id TEXT PRIMARY KEY,
          server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
          profile_id TEXT NOT NULL,
          requester_id TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('pending', 'starting', 'online', 'failed', 'unconfirmed')),
          reason TEXT,
          requested_at TEXT NOT NULL,
          completed_at TEXT,
          FOREIGN KEY (server_id, profile_id) REFERENCES server_profiles(server_id, id) ON DELETE RESTRICT
        ) STRICT;
        CREATE UNIQUE INDEX discord_start_requests_one_pending_server_idx
          ON discord_start_requests(server_id) WHERE state IN ('pending', 'starting');
        CREATE INDEX discord_start_requests_requested_idx ON discord_start_requests(requested_at);
      `);
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (12, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(13)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      database.exec(`
        DROP INDEX IF EXISTS discord_start_requests_one_pending_server_idx;
        CREATE UNIQUE INDEX discord_start_requests_one_pending_server_idx
          ON discord_start_requests(server_id) WHERE state IN ('pending', 'starting', 'unconfirmed');
      `);
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (13, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(14)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      database.exec(`
        CREATE TABLE notifications (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          operation_id TEXT NOT NULL UNIQUE,
          server_id TEXT,
          server_name TEXT NOT NULL,
          profile_name TEXT,
          action TEXT NOT NULL,
          source TEXT NOT NULL CHECK(source IN ('web', 'discord', 'system')),
          actor TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('pending', 'success', 'failed', 'unconfirmed', 'warning', 'info')),
          message TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          resolved_at TEXT,
          read_at TEXT
        ) STRICT;
        CREATE INDEX notifications_created_idx ON notifications(created_at DESC, id DESC);
        CREATE INDEX notifications_unread_idx ON notifications(read_at, created_at DESC);
      `);
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (14, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(15)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      database.exec(`
        ALTER TABLE server_backups ADD COLUMN display_name TEXT
          CHECK(display_name IS NULL OR (length(trim(display_name)) BETWEEN 1 AND 80));
      `);
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (15, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(16)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      database.exec(`
        ALTER TABLE server_profiles ADD COLUMN last_restored_backup_id TEXT;
        ALTER TABLE server_profiles ADD COLUMN last_restored_backup_name TEXT;
        ALTER TABLE server_profiles ADD COLUMN last_restored_backup_created_at TEXT;
        ALTER TABLE server_profiles ADD COLUMN last_restored_at TEXT;
      `);
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (16, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(17)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      database.exec(`
        ALTER TABLE server_backups ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0
          CHECK(pinned IN (0, 1));
      `);
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (17, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  if (!hasMigration(18)) {
    database.exec("BEGIN IMMEDIATE;");
    try {
      database.exec(`
        CREATE TABLE server_reminders (
          id TEXT PRIMARY KEY,
          server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
          profile_id TEXT,
          message TEXT NOT NULL CHECK(length(trim(message)) BETWEEN 1 AND 500),
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          completed_by TEXT,
          completed_at TEXT,
          FOREIGN KEY (server_id, profile_id) REFERENCES server_profiles(server_id, id) ON DELETE CASCADE
        ) STRICT;
        CREATE INDEX server_reminders_open_idx ON server_reminders(server_id, completed_at, created_at DESC);
      `);
      database
        .prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (18, ?)")
        .run(new Date().toISOString());
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }
}

export async function createBackup(database: Database.Database, destination: string): Promise<void> {
  const { mkdir } = await import("node:fs/promises");
  await mkdir(path.dirname(destination), { recursive: true });
  await database.backup(destination);
}
