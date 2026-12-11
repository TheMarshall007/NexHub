import { realpath, stat } from "node:fs/promises";
import path from "node:path";

export class PathPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathPolicyError";
  }
}

export function normalizeUserPath(input: string): string {
  const trimmed = input.trim();
  const unquoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))
      ? trimmed.slice(1, -1).trim()
      : trimmed;
  if (!unquoted || unquoted.includes('"') || unquoted.includes("'")) {
    throw new PathPolicyError("Informe um caminho válido, com aspas balanceadas.");
  }
  return path.normalize(unquoted);
}

function isWithin(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

export async function resolveAuthorizedPath(
  candidate: string,
  allowedRoots: readonly string[],
  kind: "file" | "directory",
): Promise<string> {
  if (allowedRoots.length === 0) {
    throw new PathPolicyError("Configure ALLOWED_SERVER_ROOTS antes de cadastrar executáveis.");
  }

  const resolved = await realpath(path.resolve(candidate));
  const roots = await Promise.all(allowedRoots.map((root) => realpath(path.resolve(root))));
  if (!roots.some((root) => isWithin(resolved, root))) {
    throw new PathPolicyError("O caminho está fora dos diretórios locais autorizados.");
  }

  const info = await stat(resolved);
  if (kind === "file" && !info.isFile()) {
    throw new PathPolicyError("O executável precisa apontar para um arquivo regular.");
  }
  if (kind === "directory" && !info.isDirectory()) {
    throw new PathPolicyError("O diretório de trabalho precisa existir.");
  }
  return resolved;
}
