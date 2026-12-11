import type { ServerRepository } from "../db/server-repository.js";
import type { ProcessManager } from "./process-manager.js";

/** Conservative idle policy: an RCON error never counts as an empty server. */
export class IdleShutdownService {
  private readonly emptySince = new Map<string, number>();
  private readonly warned = new Set<string>();
  private running = false;

  constructor(
    private readonly repository: ServerRepository,
    private readonly processes: ProcessManager,
    private readonly notify: (message: string) => Promise<void>,
  ) {}

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const server of this.repository.list()) {
        const policy = server.autoShutdownAfterMinutes;
        if (
          policy === undefined ||
          !this.processes.isManaged(server.id) ||
          !["ONLINE", "RUNNING"].includes(server.state)
        ) {
          this.reset(server.id);
          continue;
        }
        const session = this.repository.lastSession(server.id);
        const started = session ? Date.parse(session.startedAt) : Date.now();
        if (Date.now() - started < server.startupGraceMinutes * 60_000) continue;
        const playerCount = await this.playerCount(server);
        if (playerCount === null || playerCount > 0) {
          this.reset(server.id);
          continue;
        }
        const emptyAt = this.emptySince.get(server.id) ?? Date.now();
        this.emptySince.set(server.id, emptyAt);
        const emptyMinutes = (Date.now() - emptyAt) / 60_000;
        if (emptyMinutes >= policy) {
          // Check once more immediately before acting; transient RCON results do not trigger a stop.
          const finalCount = await this.playerCount(server);
          if (finalCount === null || finalCount > 0) {
            this.reset(server.id);
            continue;
          }
          await this.processes.stop(server, null);
          this.reset(server.id);
          await this.notify(`Servidor **${server.name}** desligado com segurança após ${policy} min sem jogadores.`);
        } else if (emptyMinutes >= policy - server.shutdownWarningMinutes && !this.warned.has(server.id)) {
          this.warned.add(server.id);
          await this.notify(
            `Servidor **${server.name}** será desligado em até ${Math.ceil(policy - emptyMinutes)} min se continuar vazio.`,
          );
        }
      }
    } finally {
      this.running = false;
    }
  }

  private reset(id: string): void {
    this.emptySince.delete(id);
    this.warned.delete(id);
  }

  private async playerCount(server: ReturnType<ServerRepository["list"]>[number]): Promise<number | null> {
    const manager = this.processes as ProcessManager & {
      getPlayerCount?: (value: typeof server) => Promise<number | null>;
    };
    if (manager.getPlayerCount) return manager.getPlayerCount(server);
    const players = await this.processes.getPlayers(server);
    return players === null ? null : players.length;
  }
}
