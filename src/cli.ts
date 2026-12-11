import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import path from "node:path";
import { readdir, rm } from "node:fs/promises";
import { createBackup, openDatabase, migrateDatabase } from "./db/database.js";
import { ServerRepository } from "./db/server-repository.js";
import { ServerService } from "./services/server-service.js";
import { config } from "./config.js";
import { registerCommands } from "./discord/register-commands.js";

async function main(): Promise<void> {
  const action = process.argv[2] ?? "help";
  if (action === "discord:register") {
    await registerCommands();
    console.log("Comandos de guild registrados.");
    return;
  }

  const database = await openDatabase();
  migrateDatabase(database);
  const repository = new ServerRepository(database);
  const service = new ServerService(repository, config.allowedServerRoots);
  try {
    if (action === "setup" || action === "db:migrate") {
      console.log(`Banco SQLite atualizado em ${config.dataDir}.`);
      console.log("Nenhum servidor foi iniciado e nenhum arquivo de configuração foi alterado.");
      return;
    }
    if (action === "db:backup") {
      const backupDirectory = path.join(config.dataDir, "backups");
      const timestamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
      const filename = `serverdock-${timestamp}.sqlite`;
      const destination = path.join(backupDirectory, filename);
      await createBackup(database, destination);
      const oldBackups = (await readdir(backupDirectory))
        .filter((item) => /^serverdock-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.sqlite$/.test(item))
        .sort()
        .reverse()
        .slice(7);
      await Promise.all(oldBackups.map((item) => rm(path.join(backupDirectory, item), { force: true })));
      console.log(`Backup criado: ${destination}. Retenção: até 7 cópias.`);
      return;
    }
    if (action === "server:list") {
      for (const server of service.list()) console.log(`${server.id}\t${server.name}\t${server.game}\t${server.state}`);
      return;
    }
    if (action === "server:add") {
      const prompt = createInterface({ input: stdin, output: stdout });
      try {
        const answer = async (question: string) => (await prompt.question(`${question}: `)).trim();
        const id = await answer("ID curto (letras minúsculas, números, hífen e underscore)");
        const name = await answer("Nome amigável");
        const game = await answer("Jogo");
        const adapter = await answer("Adaptador (generic/project-zomboid)");
        const executablePath = await answer("Caminho absoluto do arquivo de inicialização");
        const workingDirectory = await answer("Diretório de trabalho");
        const host = (await answer("Endereço local (padrão 127.0.0.1)")) || "127.0.0.1";
        const publicHost = await answer("Endereço para os jogadores (opcional)");
        const portText = await answer("Porta de disponibilidade TCP (opcional)");
        const rconPortText = adapter === "project-zomboid" ? await answer("Porta RCON local (opcional)") : "";
        const rconPasswordEnv = rconPortText ? await answer("Nome da variável no .env que conterá a senha RCON") : "";
        const shutdownInput =
          adapter === "generic" ? await answer("Linha de stdin para encerramento seguro (opcional)") : "";
        const autoShutdownText =
          adapter === "project-zomboid" && rconPortText
            ? await answer("Desligar após quantos minutos sem jogadores (opcional; mínimo 10)")
            : "";
        const argsText = (await answer("Argumentos para .exe/.jar, como JSON array (padrão [])")) || "[]";
        const args: unknown = JSON.parse(argsText);
        const environmentText =
          (await answer("Mapeamento de variáveis locais para o jogo como JSON (padrão {})")) || "{}";
        const environmentReferences: unknown = JSON.parse(environmentText);
        const server = await service.add({
          id,
          name,
          game,
          adapter,
          executablePath,
          workingDirectory,
          host,
          ...(publicHost ? { publicHost } : {}),
          ...(portText ? { port: Number(portText) } : {}),
          ...(rconPortText ? { rconPort: Number(rconPortText), rconPasswordEnv } : {}),
          ...(shutdownInput ? { shutdownInput } : {}),
          ...(autoShutdownText ? { autoShutdownAfterMinutes: Number(autoShutdownText) } : {}),
          args,
          environmentReferences,
        });
        console.log(`Servidor cadastrado: ${server.name} (${server.id}).`);
      } finally {
        prompt.close();
      }
      return;
    }
    if (action === "server:remove") {
      const id = process.argv[3];
      if (!id) throw new Error("Uso: npm run server:remove -- <id>");
      const server = service.get(id);
      if (server && server.state !== "OFFLINE") throw new Error("Desligue o servidor antes de removê-lo.");
      console.log(service.remove(id) ? `Servidor removido: ${id}.` : "ID não encontrado.");
      return;
    }
    console.log("Comandos: setup, db:migrate, server:list, server:add, server:remove, discord:register.");
  } finally {
    database.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Falha na CLI.");
  process.exitCode = 1;
});
