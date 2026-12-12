import path from "node:path";
import { openDatabase, migrateDatabase } from "../dist/db/database.js";
import { ServerRepository } from "../dist/db/server-repository.js";
import { config } from "../dist/config.js";

const bin = path.resolve(".test-fixtures/process-cycle");
const data = path.resolve(".test-process-cycle-data");
const repositoryDb = await openDatabase(path.join(data, "serverdock.sqlite"));
migrateDatabase(repositoryDb);
const repository = new ServerRepository(repositoryDb);
const expected = [
  {
    id: "fixture-project-zomboid",
    name: "Project Zomboid (fixture)",
    game: "Project Zomboid test fixture",
    adapter: "project-zomboid",
    executablePath: path.join(bin, "pz-fixture-server.exe"),
    workingDirectory: bin,
    args: ["FixtureDedicatedServer.dll"],
    saveDirectory: path.join(data, "saves", "pz"),
    logDirectory: path.join(data, "logs", "pz"),
    environmentReferences: { NX_FIXTURE_ROOT: "NX_FIXTURE_PZ_ROOT", NX_FIXTURE_MODE: "NX_FIXTURE_PZ_MODE" },
    host: "127.0.0.1",
    gamePort: 41991,
    gameProtocol: "udp",
    rconPort: 41993,
    rconPasswordEnv: "PZ_FIXTURE_RCON_PASSWORD",
    estimatedRamMb: 128,
    startupTimeoutSeconds: 20,
    shutdownTimeoutSeconds: 15,
    enabled: true,
  },
  {
    id: "fixture-enshrouded",
    name: "Enshrouded (fixture)",
    game: "Enshrouded test fixture",
    adapter: "enshrouded",
    executablePath: path.join(bin, "enshrouded_server.exe"),
    workingDirectory: bin,
    args: ["FixtureDedicatedServer.dll"],
    saveDirectory: path.join(data, "saves", "enshrouded"),
    logDirectory: path.join(data, "logs", "enshrouded"),
    environmentReferences: { NX_FIXTURE_ROOT: "NX_FIXTURE_ENSH_ROOT", NX_FIXTURE_MODE: "NX_FIXTURE_ENSH_MODE" },
    host: "127.0.0.1",
    gamePort: 41992,
    gameProtocol: "udp",
    maxPlayers: 8,
    estimatedRamMb: 128,
    startupTimeoutSeconds: 20,
    shutdownTimeoutSeconds: 20,
    enabled: true,
  },
];

for (const record of expected) {
  const current = repository.get(record.id);
  const expectedArgs = record.args ?? [];
  if (!current) repository.add(record);
  else if (current.executablePath !== record.executablePath || current.adapter !== record.adapter) {
    throw new Error(`Fixture ${record.id} já existe com configuração diferente; nenhum registro foi alterado.`);
  } else if (JSON.stringify(current.args) !== JSON.stringify(expectedArgs)) {
    if (current.state !== "OFFLINE" || repository.getManagedProcess(record.id))
      throw new Error(`Fixture ${record.id} está ativo ou vinculado; nenhum registro foi alterado.`);
    repository.update({ ...current, ...record, args: expectedArgs });
  }
  const actual = repository.get(record.id);
  if (!actual?.enabled) throw new Error(`Fixture ${record.id} está desabilitado; nenhum registro foi alterado.`);
}
repositoryDb.close();
console.log(`Fixtures prontos em ${data}. Os demais cadastros existentes foram preservados.`);
