export interface HostSnapshot {
  cpuPercent: number;
  totalMemoryMb: number;
  freeMemoryMb: number;
  minimumFreeMemoryMb: number;
  reservedForStartupMb: number;
  requestedRamMb: number;
  remainingAfterStartMb: number;
  availableForNewStartMb: number;
  freeDiskMb: number;
  uptimeSeconds: number;
}

export interface ServerItem {
  id: string;
  name: string;
  game: string;
  adapter: "generic" | "project-zomboid" | "enshrouded";
  description: string;
  executablePath: string;
  workingDirectory: string;
  saveDirectory?: string;
  profiles: {
    id: string;
    name: string;
    executablePath: string;
    workingDirectory: string;
    saveDirectory?: string;
    args: string[];
    restoreOrigin?: {
      backupId: string;
      backupName: string;
      backupCreatedAt: string;
      restoredAt: string;
    };
  }[];
  activeProfileId: string | null;
  activeProfileName: string | null;
  logDirectory?: string;
  args: string[];
  environmentReferences: Record<string, string>;
  shutdownInput?: string;
  shutdownTimeoutSeconds: number;
  autoShutdownAfterMinutes?: number;
  shutdownWarningMinutes: number;
  startupGraceMinutes: number;
  host: string;
  publicHost?: string;
  gamePort?: number;
  gameProtocol: "tcp" | "udp";
  monitoringPort?: number;
  maxPlayers?: number;
  estimatedRamMb: number;
  rconPort?: number;
  rconPasswordEnv?: string;
  startupTimeoutSeconds: number;
  enabled: boolean;
  state: string;
  createdAt: string;
  updatedAt: string;
  hasRcon: boolean;
  managed: boolean;
  supportsShutdown: boolean;
  adapterCapabilities: {
    playerList: boolean;
    playerCount: boolean;
    gracefulShutdown: boolean;
    readinessProbe: boolean;
    rcon: boolean;
  };
  maintenance: { enabled: boolean; reason: string; updatedAt: string };
  startBlockers: string[];
  startResources: Omit<HostSnapshot, "cpuPercent" | "uptimeSeconds"> | null;
}

export interface Overview {
  servers: ServerItem[];
  host: HostSnapshot;
  managedCount: number;
  discord: {
    configured: boolean;
    connected: boolean;
    user: string | null;
    commandRegistration?: {
      state: "not_configured" | "pending" | "success" | "failed";
      lastAttemptAt: string | null;
      error: string | null;
    };
  };
}

export interface BackupSummary {
  id: string;
  serverId: string;
  profileId: string;
  profileName: string;
  createdAt: string;
  sizeBytes: number;
  sha256: string;
  kind: "manual" | "restore-safety";
  displayName: string | null;
  pinned: boolean;
}

export interface ReminderItem {
  id: string;
  serverId: string;
  serverName: string;
  profileId: string | null;
  profileName: string | null;
  message: string;
  createdBy: string;
  createdAt: string;
  completedBy: string | null;
  completedAt: string | null;
}

export interface BackupProgress {
  operationId: string;
  serverId: string;
  profileId: string;
  profileName: string;
  action: "backup" | "restore";
  state: "running" | "complete" | "failed";
  stage: string;
  percent: number;
  filesCompleted: number;
  totalFiles: number;
  bytesCompleted: number;
  totalBytes: number;
  startedAt: string;
  updatedAt: string;
  message?: string;
}

export interface BackupState {
  backups: BackupSummary[];
  progress: BackupProgress[];
  policies?: BackupProfileState[];
}

export interface NotificationItem {
  id: number;
  operationId: string;
  serverId: string | null;
  serverName: string;
  profileName: string | null;
  action: string;
  source: "web" | "discord" | "system";
  actor: string;
  status: "pending" | "success" | "failed" | "unconfirmed" | "warning" | "info";
  message: string;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  readAt: string | null;
}

export interface BackupProfileState {
  profileId: string;
  maxBackups: number;
  intervalHours: number;
  cooldownRemainingMs: number;
  cooldownBypassAvailable: boolean;
}

let csrfToken: string | undefined;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly operationProgress?: BackupProgress,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body) headers.set("Content-Type", "application/json");
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && csrfToken) headers.set("x-csrf-token", csrfToken);
  const response = await fetch(url, { ...init, headers, credentials: "same-origin" });
  if (response.status === 204) return undefined as T;
  const result = (await response.json().catch(() => ({}))) as T & {
    error?: string;
    operationProgress?: BackupProgress;
  };
  if (!response.ok)
    throw new ApiError(result.error ?? `Request failed (${response.status}).`, result.operationProgress);
  return result;
}

export async function authStatus(): Promise<{ authenticated: boolean; csrfToken: string | null }> {
  const result = await request<{ authenticated: boolean; csrfToken: string | null }>("/api/auth/session");
  csrfToken = result.csrfToken ?? undefined;
  return result;
}

export async function login(token: string): Promise<void> {
  const preflight = await request<{ csrfToken: string }>("/api/auth/csrf");
  csrfToken = preflight.csrfToken;
  const result = await request<{ csrfToken: string }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
  csrfToken = result.csrfToken;
}

export async function logout(): Promise<void> {
  await request<void>("/api/auth/logout", { method: "POST", body: "{}" });
  csrfToken = undefined;
}

export const api = {
  getOverview: () => request<Overview>("/api/overview"),
  getSettings: () =>
    request<{ allowedRoots: string[]; dataDirectory: string; webAddress: string; discord: Overview["discord"] }>(
      "/api/settings",
    ),
  registerDiscordCommands: () =>
    request<{ discord: Overview["discord"] }>("/api/discord/register", { method: "POST", body: "{}" }),
  saveServer: (id: string | undefined, data: unknown) =>
    request<{ server: ServerItem }>(id ? `/api/servers/${encodeURIComponent(id)}` : "/api/servers", {
      method: id ? "PUT" : "POST",
      body: JSON.stringify(data),
    }),
  removeServer: (id: string) => request<void>(`/api/servers/${encodeURIComponent(id)}`, { method: "DELETE" }),
  serverAction: (id: string, action: "start" | "stop" | "restart", profileId?: string) =>
    request<{ server: ServerItem }>(`/api/servers/${encodeURIComponent(id)}/${action}`, {
      method: "POST",
      body: JSON.stringify(profileId ? { profileId } : {}),
    }),
  setMaintenance: (id: string, enabled: boolean, reason: string) =>
    request<{ server: ServerItem }>(`/api/servers/${encodeURIComponent(id)}/maintenance`, {
      method: "PUT",
      body: JSON.stringify({ enabled, reason }),
    }),
  players: (id: string) =>
    request<{ players: string[] | null; supported: boolean }>(`/api/servers/${encodeURIComponent(id)}/players`),
  backups: () => request<BackupState>("/api/backups"),
  operationProgress: () => request<{ progress: BackupProgress[] }>("/api/operations/progress"),
  serverBackups: (serverId: string) =>
    request<BackupState>("/api/servers/" + encodeURIComponent(serverId) + "/backups"),
  setBackupPolicy: (serverId: string, profileId: string, policy: { maxBackups: number; intervalHours: number }) =>
    request<{ policy: BackupProfileState }>(
      `/api/servers/${encodeURIComponent(serverId)}/backups/policies/${encodeURIComponent(profileId)}`,
      {
        method: "PUT",
        body: JSON.stringify(policy),
      },
    ),
  resetBackupCooldown: (serverId: string, profileId: string) =>
    request<{ policy: BackupProfileState }>(
      `/api/servers/${encodeURIComponent(serverId)}/backups/policies/${encodeURIComponent(profileId)}/reset-cooldown`,
      {
        method: "POST",
        body: "{}",
      },
    ),
  createBackup: (serverId: string, profileId: string, displayName?: string | null) =>
    request<{ backup: BackupSummary; removedOlderBackups: number; warning?: string }>(
      `/api/servers/${encodeURIComponent(serverId)}/backups`,
      { method: "POST", body: JSON.stringify({ profileId, displayName }) },
    ),
  renameBackup: (serverId: string, backupId: string, displayName: string | null) =>
    request<{ backup: BackupSummary }>(
      `/api/servers/${encodeURIComponent(serverId)}/backups/${encodeURIComponent(backupId)}/name`,
      { method: "PATCH", body: JSON.stringify({ displayName }) },
    ),
  pinBackup: (serverId: string, backupId: string, pinned: boolean) =>
    request<{ backup: BackupSummary }>(
      `/api/servers/${encodeURIComponent(serverId)}/backups/${encodeURIComponent(backupId)}/pin`,
      { method: "POST", body: JSON.stringify({ pinned }) },
    ),
  deleteBackup: (serverId: string, backupId: string) =>
    request<{ deleted: boolean }>(`/api/servers/${encodeURIComponent(serverId)}/backups/${encodeURIComponent(backupId)}`, {
      method: "DELETE",
    }),
  restoreBackup: (serverId: string, backupId: string, createSafetyBackup = true) =>
    request<{ backup: BackupSummary; safetyBackup?: BackupSummary; warning?: string }>(
      `/api/servers/${encodeURIComponent(serverId)}/backups/${encodeURIComponent(backupId)}/restore`,
      { method: "POST", body: JSON.stringify({ createSafetyBackup }) },
    ),
  logs: () =>
    request<{
      audit: {
        id: number;
        occurredAt: string;
        actorId: string | null;
        action: string;
        serverId: string | null;
        details: Record<string, unknown>;
      }[];
      sessions: {
        id: number;
        serverId: string;
        startedAt: string;
        stoppedAt: string | null;
        exitCode: number | null;
        startReason: string;
      }[];
    }>("/api/logs"),
  notifications: (before?: number) =>
    request<{ notifications: NotificationItem[]; unreadCount: number; hasMore: boolean }>(
      `/api/notifications?limit=100${before ? `&before=${before}` : ""}`,
    ),
  markNotificationRead: (id: number) =>
    request<{ unreadCount: number }>(`/api/notifications/${id}/read`, { method: "PATCH", body: "{}" }),
  markAllNotificationsRead: () =>
    request<{ markedRead: number; unreadCount: number }>("/api/notifications/read-all", { method: "POST", body: "{}" }),
  reminders: () => request<{ reminders: ReminderItem[] }>("/api/reminders"),
  createReminder: (serverId: string, profileId: string | null, message: string) =>
    request<{ reminder: ReminderItem }>("/api/reminders", {
      method: "POST",
      body: JSON.stringify({ serverId, profileId, message }),
    }),
  completeReminder: (id: string) =>
    request<{ completed: boolean }>(`/api/reminders/${encodeURIComponent(id)}/complete`, {
      method: "PATCH",
      body: "{}",
    }),
  root: (action: "add" | "remove", path: string) =>
    request<{ allowedRoots: string[] }>("/api/settings/roots", {
      method: "POST",
      body: JSON.stringify({ action, path }),
    }),
};
