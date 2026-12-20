import { config as loadDotenv } from "dotenv";
import path from "node:path";
import { z } from "zod";
import { applyDotenvValues } from "./config/environment.js";

const dotenvResult = loadDotenv({ path: process.env["DOTENV_CONFIG_PATH"] || ".env" });
applyDotenvValues(dotenvResult.parsed);

const optionalEnvironmentString = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(1).optional(),
);

export const envSchema = z.object({
  DISCORD_TOKEN: optionalEnvironmentString,
  DISCORD_GUILD_ID: optionalEnvironmentString,
  DISCORD_APPLICATION_ID: optionalEnvironmentString,
  NEXHOST_CHANNEL: z.enum(["stable", "development"]).default("stable"),
  DISCORD_STATUS_CHANNEL_ID: optionalEnvironmentString,
  DISCORD_ADMIN_USER_IDS: z.string().default(""),
  DISCORD_ADMIN_ROLE_IDS: z.string().default(""),
  DISCORD_VIEWER_ROLE_IDS: z.string().default(""),
  DISCORD_PLAYER_ROLE_IDS: z.string().default(""),
  DISCORD_MANAGER_ROLE_IDS: z.string().default(""),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DATA_DIR: z.string().optional(),
  ALLOWED_SERVER_ROOTS: z.string().default(""),
  HOST_MIN_FREE_MEMORY_MB: z.coerce.number().int().positive().default(4096),
  HOST_MAX_SERVERS: z.coerce.number().int().min(1).max(24).default(3),
  HOST_MIN_FREE_DISK_GB: z.coerce.number().int().positive().default(20),
  PANEL_UPDATE_SECONDS: z.coerce.number().int().min(15).max(3600).default(60),
  WEB_ADMIN_ENABLED: z.enum(["true", "false"]).default("true"),
  WEB_ADMIN_PORT: z.coerce.number().int().min(1024).max(65535).optional(),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  throw new Error(`Configuração inválida: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`);
}

const values = parsed.data;
const splitIds = (value: string): string[] =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
const dataDirectory = path.resolve(
  values.DATA_DIR ?? (values.NEXHOST_CHANNEL === "development" ? "./data-development" : "./data"),
);

export const config = {
  discordToken: values.DISCORD_TOKEN,
  guildId: values.DISCORD_GUILD_ID,
  applicationId: values.DISCORD_APPLICATION_ID,
  channel: values.NEXHOST_CHANNEL,
  statusChannelId: values.NEXHOST_CHANNEL === "development" ? undefined : values.DISCORD_STATUS_CHANNEL_ID,
  adminUserIds: splitIds(values.DISCORD_ADMIN_USER_IDS),
  adminRoleIds: splitIds(values.DISCORD_ADMIN_ROLE_IDS),
  viewerRoleIds: splitIds(values.DISCORD_VIEWER_ROLE_IDS),
  playerRoleIds: splitIds(values.DISCORD_PLAYER_ROLE_IDS),
  managerRoleIds: splitIds(values.DISCORD_MANAGER_ROLE_IDS),
  logLevel: values.LOG_LEVEL,
  dataDir: dataDirectory,
  allowedServerRoots:
    values.NEXHOST_CHANNEL === "development"
      ? [process.cwd(), dataDirectory]
      : values.ALLOWED_SERVER_ROOTS.split(path.delimiter).map((item) => item.trim()).filter(Boolean),
  minFreeMemoryMb: values.HOST_MIN_FREE_MEMORY_MB,
  maxServers: values.HOST_MAX_SERVERS,
  minFreeDiskGb: values.HOST_MIN_FREE_DISK_GB,
  panelUpdateSeconds: values.PANEL_UPDATE_SECONDS,
  webAdminEnabled: values.WEB_ADMIN_ENABLED === "true",
  webAdminPort: values.WEB_ADMIN_PORT ?? (values.NEXHOST_CHANNEL === "development" ? 3211 : 3210),
};
