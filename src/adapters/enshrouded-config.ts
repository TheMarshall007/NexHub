export interface EnshroudedImport {
  name: string;
  game: "Enshrouded";
  adapter: "enshrouded";
  executablePath: string;
  workingDirectory: string;
  gamePort: number;
  gameProtocol: "udp";
  maxPlayers?: number;
  saveDirectory?: string;
  logDirectory?: string;
}

/** Copies only supported, non-secret fields. userGroups and all its credentials are discarded. */
export function parseEnshroudedConfig(
  json: string,
  workingDirectory: string,
  executablePath: string,
): EnshroudedImport {
  const raw: unknown = JSON.parse(json);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("JSON Enshrouded inválido.");
  const config = raw as Record<string, unknown>;
  const name = typeof config["name"] === "string" ? config["name"].trim() : "";
  const queryPort = Number(config["queryPort"]);
  const slotCount = Number(config["slotCount"]);
  if (!name || !Number.isInteger(queryPort) || queryPort < 1 || queryPort > 65535)
    throw new Error("O JSON precisa conter name e queryPort válidos.");
  const safePath = (value: unknown) => {
    if (typeof value !== "string" || !value.length) return undefined;
    if (/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(value)) return value;
    return `${workingDirectory.replace(/[\\/]+$/, "")}/${value.replace(/^[\\/]+/, "")}`;
  };
  const saveDirectory = safePath(config["saveDirectory"]);
  const logDirectory = safePath(config["logDirectory"]);
  return {
    name,
    game: "Enshrouded",
    adapter: "enshrouded",
    executablePath,
    workingDirectory,
    gamePort: queryPort,
    gameProtocol: "udp",
    ...(Number.isInteger(slotCount) && slotCount >= 1 && slotCount <= 16 ? { maxPlayers: slotCount } : {}),
    ...(saveDirectory === undefined ? {} : { saveDirectory }),
    ...(logDirectory === undefined ? {} : { logDirectory }),
  };
}
