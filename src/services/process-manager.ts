import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { config } from "../config.js";
import { assertTransition } from "../domain/state-machine.js";
import type { ServerRecord, ServerState } from "../domain/server.js";
import type { GameAdapter } from "../adapters/game-adapter.js";
import { GenericGameAdapter } from "../adapters/generic-adapter.js";
import { ProjectZomboidAdapter } from "../adapters/project-zomboid-adapter.js";
import { EnshroudedAdapter, windowsConsoleLaunchCommand } from "../adapters/enshrouded-adapter.js";
import { getHostSnapshot } from "../host/resources.js";
import { ServerRepository } from "../db/server-repository.js";
import { resolveAuthorizedPath } from "../security/paths.js";
import { probeLocalPort, type LocalPortProbe, type PortProtocol } from "../security/local-port.js";
import { logger } from "../logging/logger.js";
import { prepareServerLogFolder, writeServerLog } from "../logging/server-logs.js";
import {
  matchesConfiguredProcess,
  findConfiguredProcesses,
  couldBeConfiguredProcessWithoutCommandLine,
  inspectProcesses,
  type ProcessIdentity,
  type ProcessInspector,
} from "./process-inspector.js";
import { profileForServer, serverForProfile } from "./server-profiles.js";
import { isDevelopmentFixture } from "./development-fixtures.js";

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

export function effectiveShutdownTimeoutSeconds(
  server: Pick<ServerRecord, "adapter" | "shutdownTimeoutSeconds">,
): number {
  return server.adapter === "enshrouded" ? Math.max(server.shutdownTimeoutSeconds, 240) : server.shutdownTimeoutSeconds;
}

export interface ServerStartAssessment {
  blockers: string[];
  resources: StartResourceAssessment;
}

export interface ProcessManagerOptions {
  processInspector?: ProcessInspector;
  portProbe?: (protocol: PortProtocol, port: number) => Promise<LocalPortProbe>;
  logDataDirectory?: string;
}

interface PortBinding {
  protocol: PortProtocol;
  port: number;
  purpose: string;
}

interface ManagedProcess {
  pid: number;
  configHash: string;
  profileId: string;
  child?: ChildProcess;
}

type ServerStateListener = (serverId: string, state: ServerState) => void;

export class ProcessManager {
  private readonly processes = new Map<string, ManagedProcess>();
  private readonly reconciliationBlockers = new Map<string, string>();
  private readonly reservations = new Map<string, number>();
  private readonly sessions = new Map<string, number>();
  private readonly pendingStarts = new Set<string>();
  private readonly pendingRam = new Map<string, number>();
  private readonly pendingStops = new Set<string>();
  private readonly pendingOfflineOperations = new Set<string>();
  private readonly lastStartRequest = new Map<string, number>();
  private readonly stateListeners = new Set<ServerStateListener>();
  private readonly adapters = new Map<string, GameAdapter>([
    ["generic", new GenericGameAdapter()],
    ["project-zomboid", new ProjectZomboidAdapter()],
    ["enshrouded", new EnshroudedAdapter()],
  ]);

  private readonly processInspector: ProcessInspector;
  private readonly portProbe: (protocol: PortProtocol, port: number) => Promise<LocalPortProbe>;
  private readonly logDataDirectory: string;

  constructor(
    private readonly repository: ServerRepository,
    options: ProcessManagerOptions = {},
  ) {
    this.processInspector = options.processInspector ?? inspectProcesses;
    this.portProbe = options.portProbe ?? probeLocalPort;
    this.logDataDirectory = options.logDataDirectory ?? config.dataDir;
  }

  private assertDevelopmentFixture(server: ServerRecord): void {
    if (config.channel === "development" && !isDevelopmentFixture(server)) {
      throw new Error("O canal development só pode operar os servidores sintéticos de teste incluídos.");
    }
  }

  subscribeStateChanges(listener: ServerStateListener): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  isManaged(id: string): boolean {
    const process = this.processes.get(id);
    return process !== undefined && (process.child === undefined || process.child.exitCode === null);
  }

  get activeCount(): number {
    return [...this.processes.values()].filter(
      (managed) => managed.child === undefined || managed.child.exitCode === null,
    ).length;
  }

  private configHash(server: ServerRecord, profileId: string): string {
    const identity = {
      adapter: server.adapter,
      profileId,
      executablePath: path.resolve(server.executablePath),
      workingDirectory: path.resolve(server.workingDirectory),
      saveDirectory: server.saveDirectory ? path.resolve(server.saveDirectory) : null,
      args: server.args,
      environmentReferences: server.environmentReferences,
      gamePort: server.gamePort,
      gameProtocol: server.gameProtocol,
      monitoringPort: server.monitoringPort,
      rconPort: server.rconPort,
      rconPasswordEnv: server.rconPasswordEnv,
    };
    return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  }

  private legacyConfigHash(server: ServerRecord): string {
    const identity = {
      adapter: server.adapter,
      executablePath: path.resolve(server.executablePath),
      workingDirectory: path.resolve(server.workingDirectory),
      args: server.args,
      environmentReferences: server.environmentReferences,
      gamePort: server.gamePort,
      gameProtocol: server.gameProtocol,
      monitoringPort: server.monitoringPort,
      rconPort: server.rconPort,
      rconPasswordEnv: server.rconPasswordEnv,
    };
    return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  }

  private configuredProfileMatches(server: ServerRecord, processes: readonly ProcessIdentity[]) {
    return server.profiles.flatMap((profile) => {
      const configured = serverForProfile(server, profile);
      return findConfiguredProcesses(configured, processes).map((process) => ({ process, profileId: profile.id }));
    });
  }

  private possibleHiddenProfileProcesses(server: ServerRecord, processes: readonly ProcessIdentity[]) {
    return server.profiles.flatMap((profile) => {
      const configured = serverForProfile(server, profile);
      return processes
        .filter((process) => couldBeConfiguredProcessWithoutCommandLine(configured, process))
        .map((process) => ({ process, profileId: profile.id }));
    });
  }

  private activeProfileServer(server: ServerRecord): { server: ServerRecord; profileId: string } {
    const profileId =
      this.repository.getManagedProcess(server.id)?.profileId ??
      this.repository.activeSessionProfileId(server.id) ??
      (server.profiles.length === 1 ? server.profiles[0]!.id : undefined);
    if (!profileId) throw new Error("O NexHost não consegue identificar com segurança qual mundo está ativo.");
    const profile = profileForServer(server, profileId);
    return { server: serverForProfile(server, profile), profileId: profile.id };
  }

  async reconcilePersistedProcesses(): Promise<void> {
    let processList: ProcessIdentity[];
    try {
      processList = await this.processInspector();
    } catch {
      for (const server of this.repository.list()) {
        if (server.state === "UNKNOWN" || this.repository.getManagedProcess(server.id))
          this.reconciliationBlockers.set(
            server.id,
            "Não foi possível verificar processos existentes; a instância não foi reassociada por segurança.",
          );
      }
      return;
    }

    const servers = this.repository
      .list()
      .filter((server) => config.channel !== "development" || isDevelopmentFixture(server));
    const matchesByServer = new Map(servers.map((server) => [server.id, this.configuredProfileMatches(server, processList)]));
    const ambiguousPids = new Set<number>();
    for (const server of servers) {
      const matches = matchesByServer.get(server.id) ?? [];
      for (const match of matches) {
        const occurrences = servers.flatMap((other) => matchesByServer.get(other.id) ?? []).filter((item) => item.process.pid === match.process.pid);
        if (occurrences.length > 1) ambiguousPids.add(match.process.pid);
      }
    }

    for (const server of servers) {
      const inMemory = this.processes.get(server.id);
      if (inMemory?.child) continue;
      const saved = this.repository.getManagedProcess(server.id);
      const activeSession = this.repository.activeSessionId(server.id);
      const savedProfileId = saved?.profileId ?? this.repository.activeSessionProfileId(server.id);
      const matches = matchesByServer.get(server.id) ?? [];
      const savedIdentity = saved ? processList.find((item) => item.pid === saved.pid) : undefined;
      const hiddenCandidates = this.possibleHiddenProfileProcesses(server, processList);
      if (saved && savedIdentity) {
        const profile = server.profiles.find((item) => item.id === savedProfileId);
        const currentHash = profile ? this.configHash(serverForProfile(server, profile), profile.id) : undefined;
        const safeLegacyMatch = profile?.id === `default-${server.id}` && saved.configHash === this.legacyConfigHash(server);
        if (!profile || (saved.configHash !== currentHash && !safeLegacyMatch)) {
          this.reconciliationBlockers.set(
            server.id,
            "A configuração ou o perfil mudou desde a inicialização anterior; o processo salvo não foi reassociado.",
          );
          continue;
        }
        if (safeLegacyMatch && currentHash) {
          this.repository.setManagedProcess(server.id, saved.pid, currentHash, saved.startedAt, profile.id);
        }
      }
      if (savedIdentity && hiddenCandidates.some((item) => item.process.pid === savedIdentity.pid)) {
        this.reconciliationBlockers.set(
          server.id,
          `A linha de comando do processo ${savedIdentity.pid} está inacessível; a instância não foi reassociada.`,
        );
        continue;
      }

      const matchingSaved = savedIdentity
        ? matches.find((item) => item.process.pid === savedIdentity.pid && item.profileId === savedProfileId)
        : undefined;
      const matchingSession = savedProfileId
        ? matches.filter((item) => item.profileId === savedProfileId)
        : matches.length === 1
          ? matches
          : [];
      let externalCandidate: (typeof matches)[number] | undefined;
      if (
        !saved &&
        !activeSession &&
        matches.length === 1 &&
        (server.adapter === "project-zomboid" || server.adapter === "enshrouded")
      ) {
        const candidate = matches[0]!;
        const profile = server.profiles.find((item) => item.id === candidate.profileId);
        const adapter = this.adapters.get(server.adapter);
        if (profile && adapter?.capabilitiesFor(serverForProfile(server, profile)).readinessProbe) {
          const runtimeServer = serverForProfile(server, profile);
          if ((await adapter.checkReadiness(runtimeServer)).ready) externalCandidate = candidate;
        }
      }
      const adoptable =
        matchingSaved ??
        (!saved && activeSession && matchingSession.length === 1 ? matchingSession[0] : undefined) ??
        externalCandidate;
      if (adoptable && ambiguousPids.has(adoptable.process.pid)) {
        this.reconciliationBlockers.set(
          server.id,
          `O processo ${adoptable.process.pid} pode corresponder a mais de um perfil ou cadastro; a reassociação foi bloqueada.`,
        );
        continue;
      }
      if (adoptable) {
        const profile = server.profiles.find((item) => item.id === adoptable.profileId);
        if (!profile) {
          this.reconciliationBlockers.set(server.id, "O perfil associado ao processo não existe; a instância foi bloqueada.");
          continue;
        }
        const runtimeServer = serverForProfile(server, profile);
        const hash = this.configHash(runtimeServer, profile.id);
        if (inMemory) {
          if (inMemory.pid === adoptable.process.pid && inMemory.configHash === hash) continue;
          this.reconciliationBlockers.set(
            server.id,
            "A identidade do processo mudou durante a reconciliação; a instância foi bloqueada.",
          );
          continue;
        }
        const startedAt = saved?.startedAt ?? new Date().toISOString();
        this.repository.setManagedProcess(server.id, adoptable.process.pid, hash, startedAt, profile.id);
        const sessionId = activeSession ?? this.repository.startSession(
          server.id,
          externalCandidate
            ? "ado\u00e7\u00e3o de processo iniciado manualmente"
            : "reassocia\u00e7\u00e3o ap\u00f3s rein\u00edcio do NexHost",
          profile.id,
        );
        this.sessions.set(server.id, sessionId);
        this.processes.set(server.id, { pid: adoptable.process.pid, configHash: hash, profileId: profile.id });
        this.reconciliationBlockers.delete(server.id);
        const adapter = this.adapters.get(server.adapter);
        const readiness = adapter?.capabilitiesFor(runtimeServer).readinessProbe
          ? await adapter.checkReadiness(runtimeServer)
          : { ready: false as const };
        this.setState(server.id, readiness.ready ? "ONLINE" : "RUNNING", true);
        this.repository.audit("server.process.reattached", server.id, null, {
          pid: adoptable.process.pid,
          profileId: profile.id,
        });
        continue;
      }

      if (matches.length > 0) {
        this.reconciliationBlockers.set(
          server.id,
          matches.length > 1
            ? `Foram encontrados ${matches.length} processos/perfis compatíveis; não foi possível identificar a instância com segurança.`
            : `O processo ${matches[0]!.process.pid} corresponde ao perfil "${server.profiles.find((profile) => profile.id === matches[0]!.profileId)?.name ?? "desconhecido"}", mas não existe sessão persistida que autorize reassociá-lo.`,
        );
        continue;
      }
      if (!saved && activeSession && hiddenCandidates.length > 0) {
        this.reconciliationBlockers.set(
          server.id,
          "Há processos que podem corresponder a esta instância, mas a linha de comando está inacessível; início bloqueado.",
        );
        continue;
      }

      if (saved) this.repository.clearManagedProcess(server.id);
      if (activeSession) this.repository.finishSession(activeSession, null);
      this.sessions.delete(server.id);
      this.processes.delete(server.id);
      this.reconciliationBlockers.delete(server.id);
      if (["UNKNOWN", "RUNNING", "ONLINE", "STARTING", "STOPPING", "RESTARTING"].includes(server.state))
        this.setState(server.id, "OFFLINE");
    }
  }

  startProcessMonitoring(): void {
    const timer = setInterval(() => {
      void this.reconcilePersistedProcesses().catch((error: unknown) =>
        logger.warn({ err: error }, "Falha ao reconciliar processos persistentes"),
      );
    }, 10_000);
    timer.unref();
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
        if (config.channel === "development" && !isDevelopmentFixture(server))
          blockers.push("O canal development só pode iniciar os servidores sintéticos de teste incluídos no pacote.");
        if (server.state !== "OFFLINE" && server.state !== "ERROR" && server.state !== "UNKNOWN")
          blockers.push(`Estado ${server.state} não permite iniciar até reconciliação local.`);
        if (server.state === "UNKNOWN" && processError)
          blockers.push("O estado persistido é UNKNOWN e a consulta de processos falhou; não é seguro reconciliar.");
        if (this.isManaged(server.id)) blockers.push("Já existe um processo gerenciado para esta instância.");
        const lastStart = this.lastStartRequest.get(server.id);
        if (lastStart !== undefined && Date.now() - lastStart < 10_000)
          blockers.push("Aguarde alguns segundos antes de repetir uma solicitação de início.");
        if (processError) blockers.push(processError);
        const reconciliationBlocker = this.reconciliationBlockers.get(server.id);
        if (reconciliationBlocker) blockers.push(reconciliationBlocker);

        if (processes) {
          for (const match of this.configuredProfileMatches(server, processes)) {
            blockers.push(
              `O processo ${match.process.pid} corresponde ao mundo "${server.profiles.find((profile) => profile.id === match.profileId)?.name ?? "desconhecido"}"; a instância já pode estar em execução.`,
            );
          }
          for (const candidate of this.possibleHiddenProfileProcesses(server, processes)) {
            blockers.push(
              `O processo ${candidate.process.pid} pode corresponder ao mundo "${server.profiles.find((profile) => profile.id === candidate.profileId)?.name ?? server.name}", mas a linha de comando não está acessível; não é seguro confirmar que pode iniciar.`,
            );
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
    this.assertDevelopmentFixture(server);
    return (await this.adapters.get(server.adapter)?.getPlayers(server)) ?? null;
  }

  async getPlayerCount(server: ServerRecord): Promise<number | null> {
    this.assertDevelopmentFixture(server);
    return (await this.adapters.get(server.adapter)?.getPlayerCount(server)) ?? null;
  }

  supportsPlayerList(server: ServerRecord): boolean {
    return this.adapters.get(server.adapter)?.capabilitiesFor(server).playerList ?? false;
  }

  supportsShutdown(server: ServerRecord): boolean {
    if (!(this.adapters.get(server.adapter)?.capabilitiesFor(server).gracefulShutdown ?? false)) return false;
    if (server.adapter !== "generic" || !server.shutdownInput) return true;
    const managed = this.processes.get(server.id);
    return managed?.child?.stdin != null && !managed.child.stdin.destroyed;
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
    const active = this.activeProfileServer(server);
    await this.stop(server, actorId);
    const stopped = this.repository.get(server.id);
    if (!stopped || stopped.state !== "OFFLINE")
      throw new Error("O servidor não confirmou o estado offline; a reinicialização foi cancelada.");
    this.lastStartRequest.delete(server.id);
    await this.start(stopped, actorId, active.profileId);
  }

  async start(server: ServerRecord, actorId: string | null, profileId?: string): Promise<void> {
    const profile = profileForServer(server, profileId);
    const runtimeServer = serverForProfile(server, profile);
    server = runtimeServer;
    this.assertDevelopmentFixture(server);
    if (this.pendingOfflineOperations.has(server.id))
      throw new Error("Há um backup ou restauração em andamento para este servidor. Consulte o progresso antes de tentar iniciar novamente.");
    if (this.pendingStarts.has(server.id))
      throw new Error("Uma solicitação para iniciar este servidor já está em andamento.");
    const previousRequest = this.lastStartRequest.get(server.id);
    if (previousRequest !== undefined && Date.now() - previousRequest < 10000) {
      throw new Error("Aguarde alguns segundos antes de repetir a solicitação.");
    }
    const active = this.activeCount;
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
      await this.startUnlocked(server, actorId, profile.id);
    } finally {
      this.pendingStarts.delete(server.id);
      this.pendingRam.delete(server.id);
    }
  }

  private async startUnlocked(server: ServerRecord, actorId: string | null, profileId: string): Promise<void> {
    try {
      prepareServerLogFolder(server, this.logDataDirectory);
    } catch (error) {
      logger.warn({ serverId: server.id, err: error }, "Pasta de logs do servidor indisponível");
    }
    if (!server.enabled) throw new Error("Cadastro desabilitado.");
    if (this.repository.get(server.id)?.state === "UNKNOWN") this.setState(server.id, "OFFLINE");
    this.reservations.set(server.id, server.estimatedRamMb);
    this.setState(server.id, "STARTING");
    const detached = !(server.adapter === "generic" && server.shutdownInput);
    let child: ChildProcess;
    try {
      const validatedFile = await resolveAuthorizedPath(server.executablePath, config.allowedServerRoots, "file");
      const validatedCwd = await resolveAuthorizedPath(server.workingDirectory, config.allowedServerRoots, "directory");
      const command = this.commandFor(server, validatedFile);
      child = spawn(command.file, command.args, {
        cwd: validatedCwd,
        shell: false,
        windowsVerbatimArguments: ("verbatim" in command ? command.verbatim : undefined) ?? false,
        windowsHide: true,
        detached,
        stdio: [server.adapter === "generic" && server.shutdownInput ? "pipe" : "ignore", "ignore", "ignore"],
        env: this.childEnvironment(server),
      });
    } catch (error) {
      writeServerLog(
        server.id,
        "error",
        "Falha ao iniciar processo do servidor",
        { err: error },
        this.logDataDirectory,
      );
      this.reservations.delete(server.id);
      this.setState(server.id, "ERROR");
      throw error;
    }

    if (child.pid === undefined) {
      writeServerLog(server.id, "error", "O Windows não retornou o PID do processo", {}, this.logDataDirectory);
      this.reservations.delete(server.id);
      this.setState(server.id, "ERROR");
      child.kill();
      throw new Error("O Windows não retornou o PID do processo; ele não foi registrado como gerenciado.");
    }
    let managedPid = child.pid;
    if (server.adapter === "enshrouded") {
      try {
        managedPid = await this.waitForEnshroudedPid(child, server, server.startupTimeoutSeconds * 1000);
      } catch (error) {
        writeServerLog(
          server.id,
          "error",
          "Falha ao identificar o processo do Enshrouded",
          { err: error },
          this.logDataDirectory,
        );
        this.reservations.delete(server.id);
        this.setState(server.id, "ERROR");
        throw error;
      }
    }
    const configHash = this.configHash(server, profileId);
    this.processes.set(server.id, { pid: managedPid, configHash, profileId, child });
    this.repository.setManagedProcess(server.id, managedPid, configHash, new Date().toISOString(), profileId);
    if (server.adapter === "enshrouded") (this.adapters.get(server.adapter) as EnshroudedAdapter).noteStarted(server);
    this.sessions.set(server.id, this.repository.startSession(server.id, "manual ou solicitação Discord", profileId));
    this.repository.audit("server.start.requested", server.id, actorId);
    writeServerLog(
      server.id,
      "info",
      "Servidor dedicado iniciado",
      { pid: managedPid, ...(managedPid !== child.pid ? { supervisorPid: child.pid } : {}) },
      this.logDataDirectory,
    );
    this.captureOutput(server, child);
    child.once("error", (error) => {
      writeServerLog(server.id, "error", "Falha ao criar processo do servidor", { err: error }, this.logDataDirectory);
      this.reservations.delete(server.id);
      this.repository.clearManagedProcess(server.id);
      const session = this.sessions.get(server.id);
      if (session !== undefined) this.repository.finishSession(session, null);
      this.sessions.delete(server.id);
      if (this.processes.get(server.id)?.child === child) this.processes.delete(server.id);
      this.setState(server.id, "ERROR");
    });
    child.once("exit", (code, signal) => {
      this.reservations.delete(server.id);
      this.repository.clearManagedProcess(server.id);
      const session = this.sessions.get(server.id);
      if (session !== undefined) this.repository.finishSession(session, code);
      this.sessions.delete(server.id);
      if (this.processes.get(server.id)?.child === child) this.processes.delete(server.id);
      this.repository.audit("server.process.exited", server.id, null, { code, signal });
      const current = this.repository.get(server.id)?.state;
      this.setState(
        server.id,
        code === 0 || current === "STOPPING" || (server.adapter === "enshrouded" && current === "OFFLINE")
          ? "OFFLINE"
          : "ERROR",
      );
      writeServerLog(server.id, "info", "Processo do servidor finalizado", { code, signal }, this.logDataDirectory);
    });
    if (detached) child.unref();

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
    this.assertDevelopmentFixture(server);
    const active = this.activeProfileServer(server);
    server = active.server;
    this.assertDevelopmentFixture(server);
    if (this.pendingOfflineOperations.has(server.id))
      throw new Error("Um backup deste servidor está em andamento; tente novamente depois.");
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
    const managed = this.processes.get(server.id);
    const child = managed?.child;
    if (!managed || (child && child.exitCode !== null && server.adapter !== "enshrouded"))
      throw new Error("Não há processo gerenciado ativo para este servidor.");
    const adapter = this.adapters.get(server.adapter);
    if (!adapter?.capabilitiesFor(server).gracefulShutdown) {
      throw new Error("Este adaptador ainda não tem um método de desligamento seguro configurado.");
    }
    if (!child && server.adapter === "generic" && server.shutdownInput)
      throw new Error(
        "A instância foi reassociada após reiniciar o NexHost, mas o canal stdin não pode ser recuperado. O processo foi preservado.",
      );
    this.setState(server.id, "STOPPING");
    writeServerLog(
      server.id,
      "info",
      "Solicitação de desligamento enviada",
      { pid: managed.pid },
      this.logDataDirectory,
    );
    let completed = false;
    let shutdownError: string | undefined;
    try {
      completed =
        server.adapter === "generic" && server.shutdownInput
          ? Boolean(
              child?.stdin &&
              !child.stdin.destroyed &&
              (child.stdin.write(`${server.shutdownInput}\n`), child.stdin.end(), true),
            )
          : await adapter.shutdown(server, server.adapter === "enshrouded" ? managed.pid : (child?.pid ?? managed.pid));
    } catch (error) {
      completed = false;
      shutdownError = error instanceof Error ? error.message : String(error);
    }
    if (!completed) {
      this.setState(server.id, "RUNNING");
      writeServerLog(
        server.id,
        "error",
        "Adaptador não confirmou o desligamento; processo preservado",
        {
          pid: managed.pid,
          detail: shutdownError,
        },
        this.logDataDirectory,
      );
      throw new Error(
        shutdownError
          ? `O adaptador não confirmou o desligamento. O processo foi preservado. ${shutdownError}`
          : "O adaptador não confirmou o desligamento. O processo foi preservado.",
      );
    }

    const shutdownTimeoutSeconds = effectiveShutdownTimeoutSeconds(server);
    const deadline = Date.now() + shutdownTimeoutSeconds * 1000;
    let exited = child !== undefined && server.adapter !== "enshrouded" ? child.exitCode !== null : false;
    while (!exited && Date.now() < deadline) {
      await delay(500);
      if (child && server.adapter !== "enshrouded") {
        exited = child.exitCode !== null;
      } else {
        try {
          const processes = await this.processInspector();
          const identity = processes.find((item) => item.pid === managed.pid);
          exited = identity === undefined || !matchesConfiguredProcess(server, identity);
        } catch {
          this.setState(server.id, "RUNNING");
          writeServerLog(
            server.id,
            "error",
            "Falha ao verificar a saída do processo reassociado",
            {
              pid: managed.pid,
            },
            this.logDataDirectory,
          );
          throw new Error("Não foi possível confirmar o encerramento do processo reassociado; ele foi preservado.");
        }
      }
    }
    if (!exited) {
      this.setState(server.id, "RUNNING");
      writeServerLog(
        server.id,
        "error",
        "Processo continua ativo após o timeout de desligamento",
        {
          pid: managed.pid,
          timeoutSeconds: shutdownTimeoutSeconds,
        },
        this.logDataDirectory,
      );
      throw new Error(`O comando foi enviado, mas o processo continua ativo após ${shutdownTimeoutSeconds} segundos.`);
    }
    if (server.adapter === "enshrouded" || !child) {
      this.processes.delete(server.id);
      this.repository.clearManagedProcess(server.id);
      const session = this.sessions.get(server.id);
      if (session !== undefined) this.repository.finishSession(session, null);
      this.sessions.delete(server.id);
      this.setState(server.id, "OFFLINE");
      if (server.adapter === "enshrouded" && child && child.exitCode === null) child.kill();
    }
    this.repository.audit("server.stop.requested", server.id, actorId);
    writeServerLog(server.id, "info", "Servidor dedicado encerrado", { pid: managed.pid }, this.logDataDirectory);
  }

  async withOfflineServerLock<T>(serverId: string, operation: () => Promise<T>): Promise<T> {
    if (this.pendingOfflineOperations.has(serverId)) throw new Error("Já existe uma operação de backup em andamento.");
    if (this.pendingStarts.has(serverId) || this.pendingStops.has(serverId))
      throw new Error("Há uma operação de servidor em andamento; aguarde antes de criar um backup.");
    const server = this.repository.get(serverId);
    if (!server || server.state !== "OFFLINE" || this.isManaged(serverId) || this.repository.getManagedProcess(serverId))
      throw new Error("O backup só pode ser criado quando o servidor está confirmado OFFLINE e sem processo gerenciado.");
    this.pendingOfflineOperations.add(serverId);
    try {
      const latest = this.repository.get(serverId);
      if (
        !latest ||
        latest.state !== "OFFLINE" ||
        this.isManaged(serverId) ||
        this.repository.getManagedProcess(serverId) ||
        this.pendingStarts.has(serverId) ||
        this.pendingStops.has(serverId)
      ) {
        throw new Error("O estado do servidor mudou antes do backup; nenhuma cópia foi criada.");
      }
      return await operation();
    } finally {
      this.pendingOfflineOperations.delete(serverId);
    }
  }

  private commandFor(server: ServerRecord, filename: string): { file: string; args: string[]; verbatim?: boolean } {
    const extension = path.extname(filename).toLowerCase();
    if (server.adapter === "enshrouded" && path.basename(filename).toLowerCase() !== "enshrouded_server.exe")
      throw new Error("O adaptador Enshrouded exige o executável enshrouded_server.exe.");
    if (server.adapter === "enshrouded" && server.gameProtocol !== "udp")
      throw new Error("O protocolo de conexão do Enshrouded deve ser UDP.");
    if (server.adapter === "enshrouded") return windowsConsoleLaunchCommand(filename, server.args);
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

  private setState(id: string, next: ServerState, reconciledProcess = false): void {
    const current = this.repository.get(id)?.state;
    const adoptingVerifiedProcess =
      reconciledProcess && current === "OFFLINE" && (next === "RUNNING" || next === "ONLINE");
    if (current && current !== next && !adoptingVerifiedProcess) assertTransition(current, next);
    this.repository.setState(id, next);
    if (current !== next) {
      for (const listener of this.stateListeners) {
        try {
          listener(id, next);
        } catch (error) {
          logger.warn({ serverId: id, state: next, err: error }, "Server state listener failed");
        }
      }
    }
  }

  private async waitForEnshroudedPid(child: ChildProcess, server: ServerRecord, timeoutMs: number): Promise<number> {
    const deadline = Date.now() + timeoutMs;
    const expectedExecutable = path.resolve(server.executablePath).toLowerCase();
    while (Date.now() < deadline) {
      const matches = (await this.processInspector()).filter(
        (processInfo) =>
          processInfo.executablePath !== null &&
          path.resolve(processInfo.executablePath).toLowerCase() === expectedExecutable,
      );
      if (matches.length === 1) return matches[0]!.pid;
      if (matches.length > 1)
        throw new Error(
          "Mais de um processo corresponde ao Enshrouded; o NexHost não consegue vincular uma instância com segurança.",
        );
      if (child.exitCode !== null)
        throw new Error("O lançador Enshrouded encerrou antes de confirmar o processo do servidor.");
      await delay(200);
    }
    throw new Error("O NexHost não conseguiu identificar o PID do Enshrouded após iniciar o lançador.");
  }

  private captureOutput(server: ServerRecord, child: ChildProcess): void {
    child.stdout?.on("data", (data: Buffer) =>
      writeServerLog(
        server.id,
        "info",
        "Saída do servidor recebida",
        {
          stream: "stdout",
          bytes: data.byteLength,
        },
        this.logDataDirectory,
      ),
    );
    child.stderr?.on("data", (data: Buffer) =>
      writeServerLog(
        server.id,
        "warn",
        "Saída de erro do servidor recebida",
        {
          stream: "stderr",
          bytes: data.byteLength,
        },
        this.logDataDirectory,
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
