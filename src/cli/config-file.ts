import type { ServerConfig } from "../domain/server.js";

const exportFields: readonly (keyof ServerConfig)[] = [
  "id",
  "name",
  "game",
  "adapter",
  "description",
  "executablePath",
  "workingDirectory",
  "args",
  "environmentReferences",
  "shutdownInput",
  "shutdownTimeoutSeconds",
  "shutdownWarningMinutes",
  "startupGraceMinutes",
  "host",
  "publicHost",
  "gamePort",
  "gameProtocol",
  "monitoringPort",
  "maxPlayers",
  "estimatedRamMb",
  "startupTimeoutSeconds",
  "enabled",
];

export function safeServerConfig(server: ServerConfig): Partial<ServerConfig> {
  return Object.fromEntries(
    exportFields.flatMap((key) => (server[key] === undefined ? [] : [[key, server[key]]])),
  ) as Partial<ServerConfig>;
}

export function exportConfiguration(servers: readonly ServerConfig[]): string {
  return `${JSON.stringify({ formatVersion: 1, servers: servers.map(safeServerConfig) }, null, 2)}\n`;
}

export function parseImportConfiguration(contents: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents) as unknown;
  } catch {
    throw new Error("O arquivo não contém JSON válido.");
  }
  const candidates = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && "servers" in parsed
      ? (parsed as { servers: unknown }).servers
      : [parsed];
  if (!Array.isArray(candidates) || candidates.length < 1 || candidates.length > 100) {
    throw new Error("O JSON deve conter de 1 a 100 configurações de servidor.");
  }
  return candidates;
}
