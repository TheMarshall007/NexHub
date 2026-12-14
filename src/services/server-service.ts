import path from "node:path";
import { serverConfigSchema, type ServerConfig } from "../domain/server.js";
import { normalizeUserPath, resolveAuthorizedPath } from "../security/paths.js";
import { ServerRepository } from "../db/server-repository.js";
import { config } from "../config.js";
import { isDevelopmentFixture } from "./development-fixtures.js";

export class ServerService {
  constructor(
    private readonly repository: ServerRepository,
    private readonly rootSource: readonly string[] | (() => readonly string[]),
  ) {}

  get allowedRoots(): readonly string[] {
    return typeof this.rootSource === "function" ? this.rootSource() : this.rootSource;
  }

  async add(input: unknown): Promise<ServerConfig> {
    const server = await this.validate(input);
    this.repository.add(server);
    this.repository.audit("server.added", server.id, null, { adapter: server.adapter });
    return server;
  }

  async update(id: string, input: unknown): Promise<ServerConfig> {
    const current = this.repository.get(id);
    if (!current) throw new Error(`Servidor não encontrado: ${id}`);
    if (current.state !== "OFFLINE") {
      throw new Error("Só é possível editar um servidor offline ou em manutenção.");
    }
    if (this.repository.getManagedProcess(id)) {
      throw new Error("Reconcilie o processo ativo antes de editar perfis de inicialização.");
    }
    const server = await this.validate({ ...(input as Record<string, unknown>), id });
    this.repository.update(server);
    this.repository.audit("server.updated", id, null, { adapter: server.adapter });
    return server;
  }

  async validate(input: unknown): Promise<ServerConfig> {
    const record =
      typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
    const normalized = {
      ...record,
      ...(typeof record["executablePath"] === "string"
        ? { executablePath: normalizeUserPath(record["executablePath"]) }
        : {}),
      ...(typeof record["workingDirectory"] === "string"
        ? { workingDirectory: normalizeUserPath(record["workingDirectory"]) }
        : {}),
      ...(typeof record["saveDirectory"] === "string"
        ? { saveDirectory: normalizeUserPath(record["saveDirectory"]) }
        : {}),
      ...(typeof record["logDirectory"] === "string"
        ? { logDirectory: normalizeUserPath(record["logDirectory"]) }
        : {}),
      ...(Array.isArray(record["profiles"])
        ? {
            profiles: record["profiles"].map((profile) => {
              if (typeof profile !== "object" || profile === null || Array.isArray(profile)) return profile;
              const item = profile as Record<string, unknown>;
              return {
                ...item,
                ...(typeof item["executablePath"] === "string"
                  ? { executablePath: normalizeUserPath(item["executablePath"]) }
                  : {}),
                ...(typeof item["workingDirectory"] === "string"
                  ? { workingDirectory: normalizeUserPath(item["workingDirectory"]) }
                  : {}),
                ...(typeof item["saveDirectory"] === "string"
                  ? { saveDirectory: normalizeUserPath(item["saveDirectory"]) }
                  : {}),
              };
            }),
          }
        : {}),
    };
    const candidate = serverConfigSchema.parse(normalized);
    if (config.channel === "development" && !isDevelopmentFixture(candidate)) {
      throw new Error("O canal development aceita somente os cadastros exatos dos servidores fixture incluídos.");
    }
    const profiles = await Promise.all(
      candidate.profiles.map(async (profile) => {
        const executablePath = await this.validateExecutablePath(profile.executablePath);
        const workingDirectory = await this.validateWorkingDirectory(profile.workingDirectory);
        const saveDirectory = profile.saveDirectory
          ? await resolveAuthorizedPath(profile.saveDirectory, this.allowedRoots, "directory")
          : undefined;
        const extension = path.extname(executablePath).toLowerCase();
        if (![".exe", ".bat", ".cmd", ".ps1", ".jar"].includes(extension)) {
          throw new Error("Formato de inicialização não suportado. Use .exe, .bat, .cmd, .ps1 ou .jar.");
        }
        if ([".bat", ".cmd", ".ps1"].includes(extension) && profile.args.length > 0) {
          throw new Error(
            "Por segurança, scripts precisam carregar seus próprios argumentos; argumentos externos não são aceitos.",
          );
        }
        return {
          ...profile,
          executablePath,
          workingDirectory,
          ...(saveDirectory ? { saveDirectory } : {}),
        };
      }),
    );
    const logDirectory = candidate.logDirectory
      ? await resolveAuthorizedPath(candidate.logDirectory, this.allowedRoots, "directory")
      : undefined;
    return serverConfigSchema.parse({
      ...candidate,
      profiles,
      ...(logDirectory ? { logDirectory } : {}),
    });
  }

  async validateExecutablePath(input: string): Promise<string> {
    const executablePath = await resolveAuthorizedPath(normalizeUserPath(input), this.allowedRoots, "file");
    const extension = path.extname(executablePath).toLowerCase();
    if (![".exe", ".bat", ".cmd", ".ps1", ".jar"].includes(extension)) {
      throw new Error("Formato de inicialização não suportado. Use .exe, .bat, .cmd, .ps1 ou .jar.");
    }
    return executablePath;
  }

  async validateWorkingDirectory(input: string): Promise<string> {
    return resolveAuthorizedPath(normalizeUserPath(input), this.allowedRoots, "directory");
  }

  async importMany(inputs: readonly unknown[]): Promise<ServerConfig[]> {
    if (inputs.length === 0 || inputs.length > 100) throw new Error("O arquivo deve conter de 1 a 100 servidores.");
    const candidates = await Promise.all(inputs.map((input) => this.validate(stripSecrets(input))));
    const ids = new Set<string>();
    for (const server of candidates) {
      if (ids.has(server.id) || this.repository.get(server.id)) throw new Error(`ID já cadastrado: ${server.id}`);
      ids.add(server.id);
    }
    this.repository.addMany(candidates);
    for (const server of candidates)
      this.repository.audit("server.imported", server.id, null, { adapter: server.adapter });
    return candidates;
  }

  list() {
    return this.repository.list();
  }

  get(id: string) {
    return this.repository.get(id);
  }

  remove(id: string): boolean {
    if (this.repository.hasBackups(id)) {
      throw new Error("Este servidor ainda tem backups registrados; preserve os arquivos antes de remover o cadastro.");
    }
    const removed = this.repository.remove(id);
    if (removed) this.repository.audit("server.removed", id, null);
    return removed;
  }
}

function stripSecrets(input: unknown): unknown {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return input;
  const secretFields = new Set(["rconPort", "rconPasswordEnv", "autoShutdownAfterMinutes"]);
  return Object.fromEntries(Object.entries(input).filter(([key]) => !secretFields.has(key)));
}
