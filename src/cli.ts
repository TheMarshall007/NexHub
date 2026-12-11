import { confirm, cancel, isCancel, note, text } from "@clack/prompts";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createBackup, openDatabase, migrateDatabase } from "./db/database.js";
import { ServerRepository } from "./db/server-repository.js";
import { ServerService } from "./services/server-service.js";
import { config } from "./config.js";
import { registerCommands } from "./discord/register-commands.js";
import { exportConfiguration, parseImportConfiguration } from "./cli/config-file.js";
import { runServerWizard } from "./cli/server-wizard.js";
import { normalizeUserPath } from "./security/paths.js";
import { initializeWebToken } from "./web/auth.js";

async function main(): Promise<void> {
  const action = process.argv[2] ?? "help";
  if (action === "discord:register") {
    await registerCommands();
    console.log("Guild commands registered.");
    return;
  }
  if (action === "web:token") {
    const lockPath = path.join(config.dataDir, "serverdock.pid");
    try {
      const lock = JSON.parse(await readFile(lockPath, "utf8")) as { pid?: unknown };
      if (typeof lock.pid === "number") {
        try {
          process.kill(lock.pid, 0);
          throw new Error("Stop ServerDock before rotating the local admin token.");
        } catch (error) {
          if (error instanceof Error && error.message.startsWith("Stop ServerDock")) throw error;
          if (error instanceof Error && "code" in error && error.code !== "ESRCH") {
            throw new Error("Cannot verify ServerDock process state; token was not changed.");
          }
        }
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    let reset = false;
    try {
      await readFile(path.join(config.dataDir, "web-admin-auth.json"));
      const approved = await confirm({ message: "Replace the local admin token and invalidate browser sessions?" });
      if (isCancel(approved) || !approved) {
        cancel("Token unchanged.");
        return;
      }
      reset = true;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    const token = await initializeWebToken(config.dataDir, reset);
    if (token) {
      console.log("Copy this local admin token now; it is shown only once:");
      console.log(token);
    }
    return;
  }

  const database = await openDatabase();
  migrateDatabase(database);
  const repository = new ServerRepository(database);
  const service = new ServerService(repository, config.allowedServerRoots);
  try {
    if (action === "setup" || action === "db:migrate") {
      if (action === "setup") {
        const token = await initializeWebToken(config.dataDir);
        if (token) {
          console.log("Copy this local admin token now; it is shown only once:");
          console.log(token);
        }
      }
      console.log(`SQLite database ready in ${config.dataDir}.`);
      console.log("No game server was started and no game configuration was changed.");
      return;
    }
    if (action === "db:backup") {
      const backupDirectory = path.join(config.dataDir, "backups");
      const timestamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
      const destination = path.join(backupDirectory, `serverdock-${timestamp}.sqlite`);
      await createBackup(database, destination);
      const oldBackups = (await readdir(backupDirectory))
        .filter((item) => /^serverdock-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.sqlite$/.test(item))
        .sort()
        .reverse()
        .slice(7);
      await Promise.all(oldBackups.map((item) => rm(path.join(backupDirectory, item), { force: true })));
      console.log(`Backup created: ${destination}. Retention: up to 7 copies.`);
      return;
    }
    if (action === "server:list") {
      for (const server of service.list()) console.log(`${server.id}\t${server.name}\t${server.game}\t${server.state}`);
      return;
    }
    if (action === "server:add") {
      const input = await runServerWizard(service);
      if (input) {
        const server = await service.add(input);
        console.log(`Server registered: ${server.name} (${server.id}).`);
      }
      return;
    }
    if (action === "server:edit") {
      const id = process.argv[3];
      if (!id) throw new Error("Usage: npm run server:edit -- <id>");
      const current = service.get(id);
      if (!current) throw new Error(`Server not found: ${id}`);
      const input = await runServerWizard(service, current);
      if (input) {
        const server = await service.update(id, input);
        console.log(`Server updated: ${server.name} (${server.id}).`);
      }
      return;
    }
    if (action === "server:export") {
      const pathInput = process.argv[3] ?? (await promptValue("JSON export path"));
      if (!pathInput) return;
      const destination = path.resolve(normalizeUserPath(pathInput));
      const contents = exportConfiguration(service.list());
      try {
        await readFile(destination);
        const overwrite = await confirm({ message: `File exists: ${destination}. Overwrite?` });
        if (isCancel(overwrite) || !overwrite) {
          cancel("Export cancelled; the existing file was not changed.");
          return;
        }
        await writeFile(destination, contents, "utf8");
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
        await writeFile(destination, contents, { encoding: "utf8", flag: "wx" });
      }
      console.log(`Configuration exported without RCON credential references: ${destination}`);
      return;
    }
    if (action === "server:import") {
      const pathInput = process.argv[3] ?? (await promptValue("JSON import path"));
      if (!pathInput) return;
      const source = path.resolve(normalizeUserPath(pathInput));
      const candidates = parseImportConfiguration(await readFile(source, "utf8"));
      const names = candidates.map((item) => {
        if (typeof item !== "object" || item === null || Array.isArray(item)) return "Invalid configuration";
        const record = item as Record<string, unknown>;
        return `${String(record["name"] ?? "Unnamed")} (${String(record["id"] ?? "no-id")})`;
      });
      note(names.join("\n"), `${candidates.length} configuration(s); RCON credential fields will be dropped`);
      const approved = await confirm({ message: "Validate and import these server configurations?" });
      if (isCancel(approved) || !approved) {
        cancel("Import cancelled; no server was saved.");
        return;
      }
      const imported = await service.importMany(candidates);
      console.log(`${imported.length} server(s) imported.`);
      return;
    }
    if (action === "server:remove") {
      const id = process.argv[3];
      if (!id) throw new Error("Usage: npm run server:remove -- <id>");
      const server = service.get(id);
      if (!server) {
        console.log("Server ID not found.");
        return;
      }
      if (server.state !== "OFFLINE") throw new Error("Stop the server before removing its registration.");
      const approved = await confirm({
        message: `Remove ${id}? This only removes its registration and will not stop a process.`,
      });
      if (isCancel(approved) || !approved) {
        cancel("Removal cancelled.");
        return;
      }
      console.log(service.remove(id) ? `Server registration removed: ${id}.` : "Server ID not found.");
      return;
    }
    console.log(
      "Commands: setup, db:migrate, db:backup, web:token, server:list, server:add, server:edit, server:import, server:export, server:remove, discord:register.",
    );
  } finally {
    database.close();
  }
}

async function promptValue(message: string): Promise<string | undefined> {
  const result = await text({ message });
  if (isCancel(result) || !result.trim()) {
    cancel("Operation cancelled.");
    return undefined;
  }
  return result;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "CLI failed.");
  process.exitCode = 1;
});
