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
  discord: { configured: boolean; connected: boolean; user: string | null };
}

let csrfToken: string | undefined;

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body) headers.set("Content-Type", "application/json");
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && csrfToken) headers.set("x-csrf-token", csrfToken);
  const response = await fetch(url, { ...init, headers, credentials: "same-origin" });
  if (response.status === 204) return undefined as T;
  const result = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status}).`);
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
  root: (action: "add" | "remove", path: string) =>
    request<{ allowedRoots: string[] }>("/api/settings/roots", {
      method: "POST",
      body: JSON.stringify({ action, path }),
    }),
};
