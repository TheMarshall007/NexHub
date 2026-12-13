import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ServerRecord } from "../domain/server.js";
import { config } from "../config.js";
import { logger } from "./logger.js";

export type ServerLogLevel = "info" | "warn" | "error";

function safeServerId(serverId: string): string {
  return serverId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80) || "unknown-server";
}

export function serverLogDirectory(serverId: string, dataDir = config.dataDir): string {
  return path.join(dataDir, "logs", "servers", safeServerId(serverId));
}

export function prepareServerLogFolder(server: ServerRecord, dataDir = config.dataDir): void {
  const root = serverLogDirectory(server.id, dataDir);
  const appLogDirectory = path.join(root, "nexhost");
  mkdirSync(appLogDirectory, { recursive: true });

  let nativeLogDirectory = server.logDirectory ? path.resolve(server.workingDirectory, server.logDirectory) : undefined;
  if (!nativeLogDirectory && server.adapter === "project-zomboid") {
    const conventionalDirectory = path.join(os.homedir(), "Zomboid", "Logs");
    if (existsSync(conventionalDirectory)) nativeLogDirectory = conventionalDirectory;
  }

  const nativeLogDescription = nativeLogDirectory
    ? `Logs nativos do jogo:\n${nativeLogDirectory}\n`
    : "Logs nativos do jogo: o cadastro não informa um diretório de logs.\n";
  const content = [
    `Servidor: ${server.name}`,
    `ID do cadastro: ${server.id}`,
    `Jogo/adaptador: ${server.game} / ${server.adapter}`,
    "",
    "Diagnósticos do NexHost:",
    path.join("nexhost", "runtime.jsonl"),
    "",
    nativeLogDescription.trimEnd(),
    "",
    "Os logs nativos permanecem no diretório configurado pelo servidor; o NexHost não os copia nem altera.",
    "",
  ].join("\n");
  writeFileSync(path.join(root, "LEIA-ME.txt"), content, "utf8");
}

function safeFields(value: unknown, key = ""): unknown {
  if (/(token|password|secret|rconpassword|^env$)/i.test(key)) return "[REDACTED]";
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message.replace(/\b(token|password|secret)\s*[:=]\s*\S+/gi, "$1=[REDACTED]"),
    };
  }
  if (Array.isArray(value)) return value.map((item) => safeFields(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [entryKey, safeFields(entryValue, entryKey)]),
    );
  }
  if (typeof value === "string") return value.replace(/\b(token|password|secret)\s*[:=]\s*\S+/gi, "$1=[REDACTED]");
  return value;
}

export function writeServerLog(
  serverId: string,
  level: ServerLogLevel,
  message: string,
  fields: Record<string, unknown> = {},
  dataDir = config.dataDir,
): void {
  const file = path.join(serverLogDirectory(serverId, dataDir), "nexhost", "runtime.jsonl");
  mkdirSync(path.dirname(file), { recursive: true });
  const record = {
    time: new Date().toISOString(),
    level,
    application: "nexhost",
    serverId,
    ...(safeFields(fields) as Record<string, unknown>),
    message,
  };
  try {
    appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
  } catch (error) {
    logger.error({ serverId, err: error }, "Falha ao gravar diagnóstico do servidor");
  }
}
