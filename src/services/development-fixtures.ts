import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { serverConfigSchema, type ServerRecord, type ServerConfigInput } from "../domain/server.js";
import { ServerRepository } from "../db/server-repository.js";
import { config } from "../config.js";

const fixtureDefinitions = [
  {
    id: "fixture-zomboid",
    name: "Project Zomboid (fixture)",
    gamePort: 41991,
    monitoringPort: undefined,
    adapter: "project-zomboid" as const,
    executable: "pz-fixture-server.exe",
    mode: "pz",
    rconPort: 41993,
  },
  {
    id: "fixture-enshrouded",
    name: "Enshrouded (fixture)",
    gamePort: 41992,
    monitoringPort: undefined,
    adapter: "enshrouded" as const,
    executable: "enshrouded_server.exe",
    mode: "ensh",
    rconPort: undefined,
  },
] as const;

export interface DevelopmentFixtureContext {
  channel: string;
  appRoot: string;
  dataDir: string;
  executablePath: string;
}

export function isDevelopmentFixture(
  server: Pick<ServerRecord, "id" | "adapter" | "executablePath" | "workingDirectory" | "args" | "profiles" | "host" | "gamePort" | "monitoringPort" | "rconPort" | "rconPasswordEnv" | "environmentReferences" | "saveDirectory" | "logDirectory">,
  context: DevelopmentFixtureContext = {
    channel: config.channel,
    appRoot: process.cwd(),
    dataDir: config.dataDir,
    executablePath: process.execPath,
  },
): boolean {
  if (context.channel !== "development") return true;
  const definition = fixtureDefinitions.find((item) => item.id === server.id);
  if (!definition || server.adapter !== definition.adapter || server.host !== "127.0.0.1") return false;
  const appRoot = path.resolve(context.appRoot);
  const fixtureRoot = path.join(appRoot, "fixtures");
  const dataRoot = path.join(context.dataDir, "dev-fixtures", definition.mode);
  const same = (left: string, right: string) => path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
  const expectedExecutable = path.join(fixtureRoot, definition.executable);
  const expectedSave = path.join(dataRoot, "save");
  const validLaunch = (launch: { executablePath: string; workingDirectory: string; args: string[]; saveDirectory?: string | undefined }) =>
    same(launch.executablePath, expectedExecutable) &&
    same(launch.workingDirectory, fixtureRoot) &&
    launch.args.length === 1 &&
    launch.args[0] === "FixtureDedicatedServer.dll" &&
    (!launch.saveDirectory || same(launch.saveDirectory, expectedSave));
  return (
    validLaunch(server) &&
    server.profiles.every(validLaunch) &&
    server.gamePort === definition.gamePort &&
    (definition.adapter === "project-zomboid" ? server.rconPort === definition.rconPort : server.rconPort === undefined) &&
    (definition.adapter === "project-zomboid"
      ? server.rconPasswordEnv === "NEXHOST_FIXTURE_RCON_PASSWORD"
      : server.rconPasswordEnv === undefined) &&
    server.environmentReferences["NX_FIXTURE_ROOT"] === `NEXHOST_FIXTURE_${definition.mode.toUpperCase()}_ROOT` &&
    server.environmentReferences["NX_FIXTURE_MODE"] === `NEXHOST_FIXTURE_${definition.mode.toUpperCase()}_MODE` &&
    Boolean(server.saveDirectory && same(server.saveDirectory, path.join(dataRoot, "save"))) &&
    Boolean(server.logDirectory && same(server.logDirectory, path.join(dataRoot, "logs")))
  );
}

export async function seedDevelopmentFixtures(repository: ServerRepository): Promise<void> {
  if (config.channel !== "development") return;
  for (const definition of fixtureDefinitions) {
    const dataRoot = path.join(config.dataDir, "dev-fixtures", definition.mode);
    const saveDirectory = path.join(dataRoot, "save");
    const logDirectory = path.join(dataRoot, "logs");
    await mkdir(saveDirectory, { recursive: true });
    await mkdir(logDirectory, { recursive: true });
    const initialSave = path.join(saveDirectory, "fixture-world.txt");
    try {
      await writeFile(initialSave, `NexHost isolated fixture: ${definition.id}\n`, { flag: "wx" });
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
    if (repository.get(definition.id)) continue;
    const input: ServerConfigInput = {
      id: definition.id,
      name: definition.name,
      game: definition.id === "fixture-zomboid" ? "Project Zomboid test fixture" : "Enshrouded test fixture",
      adapter: definition.adapter,
      description: "Servidor sintético isolado para validar o aplicativo development.",
      executablePath: path.join(process.cwd(), "fixtures", definition.executable),
      workingDirectory: path.join(process.cwd(), "fixtures"),
      saveDirectory,
      logDirectory,
      args: ["FixtureDedicatedServer.dll"],
      shutdownTimeoutSeconds: 15,
      host: "127.0.0.1",
      gamePort: definition.gamePort,
      gameProtocol: "udp",
      ...(definition.monitoringPort ? { monitoringPort: definition.monitoringPort } : {}),
      ...(definition.rconPort ? { rconPort: definition.rconPort, rconPasswordEnv: "NEXHOST_FIXTURE_RCON_PASSWORD" } : {}),
      maxPlayers: 8,
      estimatedRamMb: 128,
      startupTimeoutSeconds: 30,
      enabled: true,
      environmentReferences: {
        NX_FIXTURE_ROOT: `NEXHOST_FIXTURE_${definition.mode.toUpperCase()}_ROOT`,
        NX_FIXTURE_MODE: `NEXHOST_FIXTURE_${definition.mode.toUpperCase()}_MODE`,
      },
    };
    repository.add(serverConfigSchema.parse(input));
  }
}
