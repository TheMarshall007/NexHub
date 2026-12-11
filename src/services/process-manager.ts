import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { config } from "../config.js";
import { assertTransition } from "../domain/state-machine.js";
import type { ServerRecord, ServerState } from "../domain/server.js";
import type { GameAdapter } from "../adapters/game-adapter.js";
import { GenericGameAdapter } from "../adapters/generic-adapter.js";
import { ProjectZomboidAdapter } from "../adapters/project-zomboid-adapter.js";
import { getHostSnapshot } from "../host/resources.js";
import { ServerRepository } from "../db/server-repository.js";
import { resolveAuthorizedPath } from "../security/paths.js";
import { isLoopbackPortOpen } from "../security/local-port.js";
import { logger } from "../logging/logger.js";

export class ProcessManager {
  private readonly processes = new Map<string, ChildProcess>();
  private readonly reservations = new Map<string, number>();
  private readonly sessions = new Map<string, number>();
  private readonly pendingStarts = new Set<string>();
  private readonly pendingStops = new Set<string>();
  private readonly lastStartRequest = new Map<string, number>();
  private readonly adapters = new Map<string, GameAdapter>([
    ["generic", new GenericGameAdapter()],
    ["project-zomboid", new ProjectZomboidAdapter()],
  ]);

  constructor(private readonly repository: ServerRepository) {}

  isManaged(id: string): boolean {
    const process = this.processes.get(id);
    return process !== undefined && process.exitCode === null;
  }

  get activeCount(): number {
    return [...this.processes.values()].filter((child) => child.exitCode === null).length;
  }

  async getPlayers(server: ServerRecord): Promise<string[] | null> {
    return (await this.adapters.get(server.adapter)?.getPlayers(server)) ?? null;
  }

  supportsShutdown(server: ServerRecord): boolean {
    return this.adapters.get(server.adapter)?.capabilitiesFor(server).gracefulShutdown ?? false;
  }

  async restart(server: ServerRecord, actorId: string | null): Promise<void> {
    await this.stop(server, actorId);
    const stopped = this.repository.get(server.id);
    if (!stopped || stopped.state !== "OFFLINE")
      throw new Error("O servidor não confirmou o estado offline; a reinicialização foi cancelada.");
    this.lastStartRequest.delete(server.id);
    await this.start(stopped, actorId);
  }

  async start(server: ServerRecord, actorId: string | null): Promise<void> {
    if (this.pendingStarts.has(server.id))
      throw new Error("Uma solicitação para iniciar este servidor já está em andamento.");
    const previousRequest = this.lastStartRequest.get(server.id);
    if (previousRequest !== undefined && Date.now() - previousRequest < 10000) {
      throw new Error("Aguarde alguns segundos antes de repetir a solicitação.");
    }
    const active = [...this.processes.values()].filter((child) => child.exitCode === null).length;
    if (active + this.pendingStarts.size >= config.maxServers) {
      throw new Error(`Limite de ${config.maxServers} servidores ativos ou inicializando atingido.`);
    }
    this.lastStartRequest.set(server.id, Date.now());
    this.pendingStarts.add(server.id);
    try {
      await this.startUnlocked(server, actorId);
    } finally {
      this.pendingStarts.delete(server.id);
    }
  }

  private async startUnlocked(server: ServerRecord, actorId: string | null): Promise<void> {
    if (!server.enabled) throw new Error("Este servidor está desabilitado.");
    if (!server.port)
      throw new Error("Cadastre a porta TCP local do jogo antes de iniciar, para detectar processos existentes.");
    if (await isLoopbackPortOpen(server.port)) {
      throw new Error(
        `A porta local ${server.port} jÃ¡ aceita conexÃµes. O inÃ­cio foi bloqueado para evitar duplicidade.`,
      );
    }
    if (server.state !== "OFFLINE" && server.state !== "ERROR") {
      throw new Error(`O estado ${server.state} impede uma nova inicialização até reconciliação local.`);
    }
    if (this.isManaged(server.id)) throw new Error("O servidor já possui um processo gerenciado ativo.");
    const active = [...this.processes.values()].filter((child) => child.exitCode === null).length;
    if (active + this.pendingStarts.size > config.maxServers) {
      throw new Error(`Limite de ${config.maxServers} servidores ativos ou inicializando atingido.`);
    }

    const host = await getHostSnapshot();
    const reservedMb = [...this.reservations.values()].reduce((total, amount) => total + amount, 0);
    if (host.freeMemoryMb - reservedMb - server.estimatedRamMb < config.minFreeMemoryMb) {
      throw new Error(
        `Memória livre insuficiente. Livre: ${host.freeMemoryMb} MB; reserva mínima: ${config.minFreeMemoryMb} MB.`,
      );
    }
    if (host.freeDiskMb < config.minFreeDiskGb * 1024) {
      throw new Error(`Espaço livre abaixo do limite configurado (${host.freeDiskMb} MB livres).`);
    }

    this.reservations.set(server.id, server.estimatedRamMb);
    this.setState(server.id, "STARTING");
    let child: ChildProcess;
    try {
      const validatedFile = await resolveAuthorizedPath(server.executablePath, config.allowedServerRoots, "file");
      const validatedCwd = await resolveAuthorizedPath(server.workingDirectory, config.allowedServerRoots, "directory");
      const command = this.commandFor(server, validatedFile);
      child = spawn(command.file, command.args, {
        cwd: validatedCwd,
        shell: false,
        windowsVerbatimArguments: command.verbatim ?? false,
        windowsHide: true,
        stdio: [server.adapter === "generic" && server.shutdownInput ? "pipe" : "ignore", "pipe", "pipe"],
        env: this.childEnvironment(server),
      });
    } catch (error) {
      this.reservations.delete(server.id);
      this.setState(server.id, "ERROR");
      throw error;
    }

    this.processes.set(server.id, child);
    this.sessions.set(server.id, this.repository.startSession(server.id, "manual ou solicitação Discord"));
    this.repository.audit("server.start.requested", server.id, actorId);
    logger.info({ serverId: server.id, pid: child.pid }, "Servidor dedicado iniciado");
    this.captureOutput(server, child);
    child.once("error", (error) => {
      logger.error({ serverId: server.id, err: error }, "Falha ao criar processo do servidor");
      this.reservations.delete(server.id);
      const session = this.sessions.get(server.id);
      if (session !== undefined) this.repository.finishSession(session, null);
      this.sessions.delete(server.id);
      if (this.processes.get(server.id) === child) this.processes.delete(server.id);
      this.setState(server.id, "ERROR");
    });
    child.once("exit", (code, signal) => {
      this.reservations.delete(server.id);
      const session = this.sessions.get(server.id);
      if (session !== undefined) this.repository.finishSession(session, code);
      this.sessions.delete(server.id);
      if (this.processes.get(server.id) === child) this.processes.delete(server.id);
      this.repository.audit("server.process.exited", server.id, null, { code, signal });
      const current = this.repository.get(server.id)?.state;
      this.setState(server.id, code === 0 ? "OFFLINE" : current === "STOPPING" ? "OFFLINE" : "ERROR");
      logger.info({ serverId: server.id, code, signal }, "Processo do servidor finalizado");
    });

    const deadline = Date.now() + server.startupTimeoutSeconds * 1000;
    const adapter = this.adapters.get(server.adapter);
    if (!adapter) throw new Error(`Adaptador desconhecido: ${server.adapter}`);
    while (Date.now() < deadline && child.exitCode === null) {
      if (adapter.capabilitiesFor(server).readinessProbe) {
        const readiness = await adapter.checkReadiness(server);
        if (readiness.ready) {
          this.reservations.delete(server.id);
          this.setState(server.id, "ONLINE");
          this.repository.audit("server.online", server.id, null, { source: readiness.source });
          return;
        }
      }
      await delay(1000);
    }
    this.reservations.delete(server.id);
    if (child.exitCode === null) this.setState(server.id, "RUNNING");
    else if (this.repository.get(server.id)?.state === "STARTING") this.setState(server.id, "ERROR");
  }

  async stop(server: ServerRecord, actorId: string | null): Promise<void> {
    if (this.pendingStops.has(server.id))
      throw new Error("Uma solicitação para encerrar este servidor já está em andamento.");
    this.pendingStops.add(server.id);
    try {
      await this.stopUnlocked(server, actorId);
    } finally {
      this.pendingStops.delete(server.id);
    }
  }

  private async stopUnlocked(server: ServerRecord, actorId: string | null): Promise<void> {
    const child = this.processes.get(server.id);
    if (!child || child.exitCode !== null) throw new Error("Não há processo gerenciado ativo para este servidor.");
    const adapter = this.adapters.get(server.adapter);
    if (!adapter?.capabilitiesFor(server).gracefulShutdown) {
      throw new Error("Este adaptador ainda não tem um método de desligamento seguro configurado.");
    }
    this.setState(server.id, "STOPPING");
    let completed = false;
    try {
      completed =
        server.adapter === "generic" && server.shutdownInput
          ? Boolean(
              child.stdin &&
              !child.stdin.destroyed &&
              (child.stdin.write(`${server.shutdownInput}\n`), child.stdin.end(), true),
            )
          : await adapter.shutdown(server);
    } catch {
      completed = false;
    }
    if (!completed) {
      this.setState(server.id, "RUNNING");
      throw new Error("O adaptador não confirmou o desligamento. O processo foi preservado.");
    }
    const deadline = Date.now() + server.shutdownTimeoutSeconds * 1000;
    while (child.exitCode === null && Date.now() < deadline) await delay(500);
    if (child.exitCode === null) {
      this.setState(server.id, "RUNNING");
      throw new Error(
        `O comando foi enviado, mas o processo continua ativo após ${server.shutdownTimeoutSeconds} segundos.`,
      );
    }
    this.repository.audit("server.stop.requested", server.id, actorId);
  }

  private commandFor(server: ServerRecord, filename: string): { file: string; args: string[]; verbatim?: boolean } {
    const extension = path.extname(filename).toLowerCase();
    if (extension === ".exe") return { file: filename, args: server.args };
    if (extension === ".jar") return { file: "java.exe", args: ["-jar", filename, ...server.args] };
    if (extension === ".ps1")
      return { file: "powershell.exe", args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", filename] };
    if (extension === ".bat" || extension === ".cmd") {
      if (/[&|<>^%!\r\n]/.test(filename))
        throw new Error("O caminho do script contém caracteres não seguros para cmd.exe.");
      return { file: process.env["ComSpec"] ?? "cmd.exe", args: ["/d", "/s", "/c", `""${filename}""`], verbatim: true };
    }
    throw new Error(`Extensão não permitida: ${extension}`);
  }

  private setState(id: string, next: ServerState): void {
    const current = this.repository.get(id)?.state;
    if (current && current !== next) assertTransition(current, next);
    this.repository.setState(id, next);
  }

  private captureOutput(server: ServerRecord, child: ChildProcess): void {
    child.stdout?.on("data", (data: Buffer) =>
      logger.info({ serverId: server.id, stream: "stdout", bytes: data.byteLength }, "Saída do servidor recebida"),
    );
    child.stderr?.on("data", (data: Buffer) =>
      logger.warn(
        { serverId: server.id, stream: "stderr", bytes: data.byteLength },
        "Saída de erro do servidor recebida",
      ),
    );
  }

  private childEnvironment(server: ServerRecord): NodeJS.ProcessEnv {
    const inherited = [
      "SystemRoot",
      "WINDIR",
      "PATH",
      "TEMP",
      "TMP",
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
      "ProgramData",
    ];
    const environment = Object.fromEntries(
      inherited.flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key]]])),
    ) as NodeJS.ProcessEnv;
    for (const [childName, sourceName] of Object.entries(server.environmentReferences)) {
      const value = process.env[sourceName];
      if (value !== undefined) environment[childName] = value;
    }
    return environment;
  }
}
