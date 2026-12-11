import path from "node:path";
import { serverConfigSchema, type ServerConfig } from "../domain/server.js";
import { resolveAuthorizedPath } from "../security/paths.js";
import { ServerRepository } from "../db/server-repository.js";

export class ServerService {
  constructor(
    private readonly repository: ServerRepository,
    private readonly allowedRoots: readonly string[],
  ) {}

  async add(input: unknown): Promise<ServerConfig> {
    const candidate = serverConfigSchema.parse(input);
    const executablePath = await resolveAuthorizedPath(candidate.executablePath, this.allowedRoots, "file");
    const workingDirectory = await resolveAuthorizedPath(candidate.workingDirectory, this.allowedRoots, "directory");
    const extension = path.extname(executablePath).toLowerCase();
    if (![".exe", ".bat", ".cmd", ".ps1", ".jar"].includes(extension)) {
      throw new Error("Formato de inicialização não suportado. Use .exe, .bat, .cmd, .ps1 ou .jar.");
    }
    if ([".bat", ".cmd", ".ps1"].includes(extension) && candidate.args.length > 0) {
      throw new Error(
        "Por segurança, scripts precisam carregar seus próprios argumentos; argumentos externos não são aceitos.",
      );
    }
    const server = serverConfigSchema.parse({ ...candidate, executablePath, workingDirectory });
    this.repository.add(server);
    this.repository.audit("server.added", server.id, null, { adapter: server.adapter });
    return server;
  }

  list() {
    return this.repository.list();
  }

  get(id: string) {
    return this.repository.get(id);
  }

  remove(id: string): boolean {
    const removed = this.repository.remove(id);
    if (removed) this.repository.audit("server.removed", id, null);
    return removed;
  }
}
