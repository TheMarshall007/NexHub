import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { config } from "../config.js";
import { assertTransition } from "../domain/state-machine.js";
import type { ServerRecord, ServerState } from "../domain/server.js";
import type { GameAdapter } from "../adapters/game-adapter.js";
import { GenericGameAdapter } from "../adapters/generic-adapter.js";
import { ProjectZomboidAdapter } from "../adapters/project-zomboid-adapter.js";
import { EnshroudedAdapter } from "../adapters/enshrouded-adapter.js";
import { getHostSnapshot } from "../host/resources.js";
import { ServerRepository } from "../db/server-repository.js";
import { resolveAuthorizedPath } from "../security/paths.js";
import { probeLocalPort, type LocalPortProbe, type PortProtocol } from "../security/local-port.js";
import { logger } from "../logging/logger.js";
import {
  findConfiguredProcesses,
  couldBeConfiguredProcessWithoutCommandLine,
  inspectProcesses,
  type ProcessIdentity,
  type ProcessInspector,
} from "./process-inspector.js";

export interface StartResourceAssessment {
  freeMemoryMb: number;
  totalMemoryMb: number;
  minimumFreeMemoryMb: number;
  reservedForStartupMb: number;
  requestedRamMb: number;
  remainingAfterStartMb: number;
  availableForNewStartMb: number;
  freeDiskMb: number;
  minimumFreeDiskMb: number;
}

export interface ServerStartAssessment {
  blockers: string[];
  resources: StartResourceAssessment;
}

export interface ProcessManagerOptions {
  processInspector?: ProcessInspector;
  portProbe?: (protocol: PortProtocol, port: number) => Promise<LocalPortProbe>;
}

interface PortBinding {
  protocol: PortProtocol;
  port: number;
  purpose: string;
}

export class ProcessManager {
  private readonly processes = new Map<string, ChildProcess>();
  private readonly reservations = new Map<string, number>();
  private readonly sessions = new Map<string, number>();
  private readonly pendingStarts = new Set<string>();
  private readonly pendingRam = new Map<string, number>();
  private readonly pendingStops = new Set<string>();
  private readonly lastStartRequest = new Map<string, number>();
  private readonly adapters = new Map<string, GameAdapter>([
    ["generic", new GenericGameAdapter()],
    ["project-zomboid", new ProjectZomboidAdapter()],
    ["enshrouded", new EnshroudedAdapter()],
  ]);

  private readonly processInspector: ProcessInspector;
  private readonly portProbe: (protocol: PortProtocol, port: number) => Promise<LocalPortProbe>;

  constructor(
    private readonly repository: ServerRepository,
    options: ProcessManagerOptions = {},
  ) {
    this.processInspector = options.processInspector ?? inspectProcesses;
    this.portProbe = options.portProbe ?? probeLocalPort;
  }

  isManaged(id: string): boolean {
    const process = this.processes.get(id);
    return process !== undefined && process.exitCode === null;
  }

  get activeCount(): number {
    return [...this.processes.values()].filter((child) => child.exitCode === null).length;
  }

  async getStartAssessments(servers: readonly ServerRecord[]): Promise<Map<string, ServerStartAssessment>> {
    let host: Awaited<ReturnType<typeof getHostSnapshot>> | undefined;
    let processes: ProcessIdentity[] | undefined;
    let hostError: string | undefined;
    let processError: string | undefined;
    try {
      host = await getHostSnapshot();
    } catch {
      hostError = "Não foi possível medir os recursos do host; a inicialização foi bloqueada por segurança.";
    }
    try {
      processes = await this.processInspector();
    } catch {
      processError = "Não foi possível verificar os processos existentes; a inicialização foi bloqueada por segurança.";
    }
    const configured = this.repository.list();
    const assessments = await Promise.all(
      servers.map(async (server) => {
        const blockers: string[] = [];
        if (!server.enabled) blockers.push("Cadastro desabilitado.");
        if (server.state !== "OFFLINE" && server.state !== "ERROR" && server.state !== "UNKNOWN")
          blockers.push(`Estado ${server.state} não permite iniciar até reconciliação local.`);
        if (server.state === "UNKNOWN" && processError)
          blockers.push("O estado persistido é UNKNOWN e a consulta de processos falhou; não é seguro reconciliar.");
        if (this.isManaged(server.id)) blockers.push("Já existe um processo gerenciado para esta instância.");
        const lastStart = this.lastStartRequest.get(server.id);
        if (lastStart !== undefined && Date.now() - lastStart < 10_000)
          blockers.push("Aguarde alguns segundos antes de repetir uma solicitação de início.");
        if (processError) blockers.push(processError);

        if (processes) {
          for (const candidate of configured) {
            for (const match of findConfiguredProcesses(candidate, processes)) {
              blockers.push(
                candidate.id === server.id
                  ? `O processo ${match.pid} corresponde a esta configuração; a instância já pode estar em execução.`
                  : `O processo ${match.pid} corresponde ao servidor cadastrado "${candidate.name}".`,
              );
            }
            for (const candidateProcess of processes.filter((processInfo) =>
              couldBeConfiguredProcessWithoutCommandLine(candidate, processInfo),
            )) {
              blockers.push(
                `O processo ${candidateProcess.pid} pode corresponder a "${candidate.name}", mas a linha de comando não está acessível; não é seguro confirmar que pode iniciar.`,
              );
            }
          }
        }

        const bindings = this.bindingsFor(server);
        const unique = new Map(bindings.map((binding) => [`${binding.protocol}:${binding.port}`, binding]));
        for (const binding of unique.values()) {
          for (const other of configured) {
            if (other.id === server.id) continue;
            const collision = this.bindingsFor(other).find(
              (candidate) => candidate.protocol === binding.protocol && candidate.port === binding.port,
            );
            if (collision)
              blockers.push(
                `Conflito ${binding.protocol.toUpperCase()} na porta ${binding.port}: também configurada para "${other.name}" (${collision.purpose}).`,
              );
          }
          try {
            const probe = await this.portProbe(binding.protocol, binding.port);
            if (!probe.available)
              blockers.push(
                probe.reason ??
                  `A porta ${binding.protocol.toUpperCase()} ${binding.port} está ocupada; ocupação não confirma que o jogo esteja pronto.`,
              );
          } catch {
            blockers.push(
              `Não foi possível verificar a porta ${binding.protocol.toUpperCase()} ${binding.port}; início bloqueado por segurança.`,
            );
          }
        }

        if (
          server.adapter === "project-zomboid" &&
          server.rconPort &&
          server.rconPasswordEnv &&
          !process.env[server.rconPasswordEnv]
        ) {
          blockers.push(`RCON está configurado, mas a variável ${server.rconPasswordEnv} não contém uma senha local.`);
        }
        if (server.adapter === "project-zomboid" && server.rconPort && server.rconPasswordEnv) {
          const adapter = this.adapters.get(server.adapter);
          if (process.env[server.rconPasswordEnv] && adapter && (await adapter.checkReadiness(server)).ready)
            blockers.push("RCON autenticado respondeu para esta configuração; a instância já está em execução.");
        }

        const reservedForStartupMb =
          [...this.reservations.values()].reduce((sum, amount) => sum + amount, 0) +
          [...this.pendingRam.entries()]
            .filter(([id]) => id !== server.id)
            .reduce((sum, [, amount]) => sum + amount, 0);
        const resources: StartResourceAssessment = {
          freeMemoryMb: host?.freeMemoryMb ?? 0,
          totalMemoryMb: host?.totalMemoryMb ?? 0,
          minimumFreeMemoryMb: config.minFreeMemoryMb,
          reservedForStartupMb,
          requestedRamMb: server.estimatedRamMb,
          remainingAfterStartMb: (host?.freeMemoryMb ?? 0) - reservedForStartupMb - server.estimatedRamMb,
          availableForNewStartMb: Math.max(
            0,
            (host?.freeMemoryMb ?? 0) - reservedForStartupMb - config.minFreeMemoryMb,
          ),
          freeDiskMb: host?.freeDiskMb ?? 0,
          minimumFreeDiskMb: config.minFreeDiskGb * 1024,
        };
        if (hostError) blockers.push(hostError);
        else if (resources.remainingAfterStartMb < resources.minimumFreeMemoryMb)
          blockers.push(
            `Memória insuficiente: ${resources.freeMemoryMb} MB livres − ${resources.reservedForStartupMb} MB reservados − ${resources.requestedRamMb} MB desta instância = ${resources.remainingAfterStartMb} MB; mínimo livre: ${resources.minimumFreeMemoryMb} MB.`,
          );
        if (!hostError && resources.freeDiskMb < resources.minimumFreeDiskMb)
          blockers.push(
            `Espaço em disco insuficiente: ${resources.freeDiskMb} MB livres; mínimo configurado: ${resources.minimumFreeDiskMb} MB.`,
          );
        const activeOthers = this.activeCount + [...this.pendingStarts].filter((id) => id !== server.id).length;
        if (activeOthers >= config.maxServers)
          blockers.push(`Limite de ${config.maxServers} servidores ativos ou inicializando atingido.`);
        return [server.id, { blockers: [...new Set(blockers)], resources }] as [string, ServerStartAssessment];
      }),
    );
    return new Map(assessments);
  }

  async getResourceSnapshot(): Promise<StartResourceAssessment> {
    const host = await getHostSnapshot();
    const reservedForStartupMb =
      [...this.reservations.values()].reduce((sum, amount) => sum + amount, 0) +
      [...this.pendingRam.values()].reduce((sum, amount) => sum + amount, 0);
    return {
      freeMemoryMb: host.freeMemoryMb,
      totalMemoryMb: host.totalMemoryMb,
      minimumFreeMemoryMb: config.minFreeMemoryMb,
      reservedForStartupMb,
      requestedRamMb: 0,
      remainingAfterStartMb: host.freeMemoryMb - reservedForStartupMb,
      availableForNewStartMb: Math.max(0, host.freeMemoryMb - reservedForStartupMb - config.minFreeMemoryMb),
      freeDiskMb: host.freeDiskMb,
      minimumFreeDiskMb: config.minFreeDiskGb * 1024,
    };
  }

  private bindingsFor(server: ServerRecord): PortBinding[] {
    return [
      ...(server.gamePort === undefined
        ? []
        : [{ protocol: server.gameProtocol, port: server.gamePort, purpose: "conexão de jogadores" }]),
      ...(server.monitoringPort === undefined
        ? []
        : [{ protocol: "tcp" as const, port: server.monitoringPort, purpose: "monitoramento TCP" }]),
      ...(server.rconPort === undefined ? [] : [{ protocol: "tcp" as const, port: server.rconPort, purpose: "RCON" }]),
    ];
  }

  async getPlayers(server: ServerRecord): Promise<string[] | null> {
    return (await this.adapters.get(server.adapter)?.getPlayers(server)) ?? null;
  }

  async getPlayerCount(server: ServerRecord): Promise<number | null> {
    return (await this.adapters.get(server.adapter)?.getPlayerCount(server)) ?? null;
  }

  supportsShutdown(server: ServerRecord): boolean {
    return this.adapters.get(server.adapter)?.capabilitiesFor(server).gracefulShutdown ?? false;
  }

  capabilitiesFor(server: ServerRecord) {
    return (
      this.adapters.get(server.adapter)?.capabilitiesFor(server) ?? {
        playerList: false,
        playerCount: false,
        gracefulShutdown: false,
        readinessProbe: false,
        rcon: false,
      }
    );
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
    this.pendingStarts.add(server.id);
    this.pendingRam.set(server.id, server.estimatedRamMb);
    try {
      const assessment = (await this.getStartAssessments([server])).get(server.id)!;
      if (assessment.blockers.length) {
        throw new Error(assessment.blockers.join("\n"));
      }
      this.lastStartRequest.set(server.id, Date.now());
      await this.startUnlocked(server, actorId);
    } finally {
      this.pendingStarts.delete(server.id);
      this.pendingRam.delete(server.id);
    }
  }

  private async startUnlocked(server: ServerRecord, actorId: string | null): Promise<void> {
    if (!server.enabled) throw new Error("Cadastro desabilitado.");
    if (this.repository.get(server.id)?.state === "UNKNOWN") this.setState(server.id, "OFFLINE");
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
        detached: server.adapter === "enshrouded",
        stdio: [server.adapter === "generic" && server.shutdownInput ? "pipe" : "ignore", "pipe", "pipe"],
        env: this.childEnvironment(server),
      });
    } catch (error) {
      this.reservations.delete(server.id);
      this.setState(server.id, "ERROR");
      throw error;
    }

    this.processes.set(server.id, child);
    if (server.adapter === "enshrouded") (this.adapters.get(server.adapter) as EnshroudedAdapter).noteStarted(server);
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
    if (!adapter.capabilitiesFor(server).readinessProbe) {
      this.reservations.delete(server.id);
      if (child.exitCode === null) this.setState(server.id, "RUNNING");
      return;
    }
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
          : await adapter.shutdown(server, child.pid);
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
    if (server.adapter === "enshrouded" && path.basename(filename).toLowerCase() !== "enshrouded_server.exe")
      throw new Error("O adaptador Enshrouded exige o executável enshrouded_server.exe.");
    if (server.adapter === "enshrouded" && server.gameProtocol !== "udp")
      throw new Error("O protocolo de conexão do Enshrouded deve ser UDP.");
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
