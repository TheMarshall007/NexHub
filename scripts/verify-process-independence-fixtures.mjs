import { spawn } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SourceRconClient } from "../dist/adapters/source-rcon-client.js";
import { EnshroudedAdapter } from "../dist/adapters/enshrouded-adapter.js";
import { SteamServerQuery } from "../dist/adapters/steam-query.js";

if (process.platform !== "win32") throw new Error("Este smoke test verifica sinais nativos do Windows.");
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtureBin = path.join(projectRoot, ".test-fixtures", "process-cycle");
const dataRoot = path.join(projectRoot, ".test-process-cycle-data", "fixture-smoke");
const pzExecutable = path.join(fixtureBin, "pz-fixture-server.exe");
const enshExecutable = path.join(fixtureBin, "enshrouded_server.exe");
const assembly = path.join(fixtureBin, "FixtureDedicatedServer.dll");
const useDotnetHost = process.env["NX_FIXTURE_USE_DOTNET"] === "1";
const password = "nexhost-local-fixture-only";
const pzRoot = path.join(dataRoot, "pz");
const enshRoot = path.join(dataRoot, "enshrouded");
let pz;
let ensh;
let launchError;

async function waitForExit(child, timeoutMs = 12000) {
  if (child.exitCode !== null) return;
  await Promise.race([
    new Promise((resolve, reject) => {
      child.once("exit", resolve);
      child.once("error", reject);
    }),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Fixture PID ${child.pid} não encerrou.`)), timeoutMs)),
  ]);
}

function launch(executable, mode, root) {
  return spawn(useDotnetHost ? (process.env["DOTNET_HOST_PATH"] ?? "dotnet.exe") : executable, [assembly], {
    cwd: fixtureBin,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, NX_FIXTURE_MODE: mode, NX_FIXTURE_ROOT: root },
  });
}

try {
  await mkdir(pzRoot, { recursive: true });
  await mkdir(enshRoot, { recursive: true });
  await rm(path.join(pzRoot, "pz.save-marker"), { force: true });
  await rm(path.join(enshRoot, "ensh.save-marker"), { force: true });
  try {
    pz = launch(pzExecutable, "pz", pzRoot);
    ensh = launch(enshExecutable, "ensh", enshRoot);
  } catch (error) {
    throw new Error(`O Windows bloqueu o executável fixture (${error.code ?? "erro de criação do processo"}); confira a política de Controle de Aplicativos.`, { cause: error });
  }
  for (const child of [pz, ensh]) child.once("error", (error) => (launchError = error));

  const rcon = new SourceRconClient("127.0.0.1", 41993, password);
  const players = new SteamServerQuery();
  let rconResponse;
  let enshInfo;
  const readyDeadline = Date.now() + 15000;
  while (Date.now() < readyDeadline && (!rconResponse || !enshInfo)) {
    if (launchError) throw new Error(`Windows bloqueou o executável fixture (${launchError.code}); confira a política de Controle de Aplicativos.`, { cause: launchError });
    if (!rconResponse) rconResponse = await rcon.execute("players").catch(() => undefined);
    if (!enshInfo) enshInfo = await players.info("127.0.0.1", 41992).catch(() => undefined);
    if (!rconResponse || !enshInfo) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!rconResponse?.includes("Players connected (0)")) throw new Error("RCON do fixture PZ não respondeu corretamente.");
  if (enshInfo?.name !== "Enshrouded Fixture" || enshInfo.players !== 0)
    throw new Error("Steam A2S_INFO do fixture Enshrouded não respondeu corretamente.");
  const enshPlayers = await players.players("127.0.0.1", 41992);
  if (enshPlayers.length !== 0) throw new Error("A2S_PLAYER do fixture deveria informar zero jogadores.");

  await rcon.execute("save");
  await rcon.execute("quit");
  await new EnshroudedAdapter().shutdown({}, ensh.pid);
  await Promise.all([waitForExit(pz), waitForExit(ensh)]);
  await Promise.all([readFile(path.join(pzRoot, "pz.save-marker")), readFile(path.join(enshRoot, "ensh.save-marker"))]);
  console.log("Fixtures OK: RCON PZ, A2S_INFO/A2S_PLAYER Enshrouded e saves em desligamento gracioso.");
} catch (error) {
  if (pz?.exitCode === null) await new SourceRconClient("127.0.0.1", 41993, password).execute("quit").catch(() => {});
  if (ensh?.exitCode === null) await new EnshroudedAdapter().shutdown({}, ensh.pid);
  throw error;
}
