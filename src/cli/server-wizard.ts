import path from "node:path";
import { cancel, intro, isCancel, log, note, outro, select, text } from "@clack/prompts";
import { z } from "zod";
import { serverLaunchProfileSchema, type ServerConfig } from "../domain/server.js";
import { normalizeUserPath } from "../security/paths.js";
import { ServerService } from "../services/server-service.js";

type Draft = Record<string, unknown>;
type Key = keyof ServerConfig;
type Parsed = { value: unknown } | { error: string };
type Parser = (raw: string) => Parsed | Promise<Parsed>;

export function updateDraftField<T extends Record<string, unknown>>(draft: T, key: string, value: unknown): T {
  return { ...draft, [key]: value };
}

const optionalNumber = (min: number, max: number) =>
  z.union([z.literal("").transform(() => undefined), z.coerce.number().int().min(min).max(max)]);
const textValue = (min: number, max: number) => z.string().trim().min(min).max(max);
const idValue = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{1,47}$/, "Use 2 a 48 caracteres: letras minúsculas, números, _ ou -.");
const adapterOptions = [
  { value: "generic" as const, label: "Genérico" },
  { value: "project-zomboid" as const, label: "Project Zomboid" },
  { value: "enshrouded" as const, label: "Enshrouded Dedicated Server" },
];

const labels: Partial<Record<Key, string>> = {
  id: "Identificador",
  name: "Nome",
  game: "Jogo",
  adapter: "Adaptador",
  description: "Descrição",
  executablePath: "Executável ou script",
  workingDirectory: "Diretório de trabalho",
  saveDirectory: "Diretório do save do mundo principal (opcional)",
  profiles: "Perfis de mundos em JSON",
  args: "Argumentos JSON",
  environmentReferences: "Referências de ambiente JSON",
  shutdownInput: "Linha stdin para encerrar (opcional)",
  shutdownTimeoutSeconds: "Timeout de encerramento (5–300 s)",
  autoShutdownAfterMinutes: "Inatividade para desligar (opcional)",
  shutdownWarningMinutes: "Aviso antes do desligamento (min)",
  startupGraceMinutes: "Carência após início (min)",
  host: "Host local",
  publicHost: "Host público (opcional)",
  gamePort: "Porta de conexão dos jogadores (opcional)",
  gameProtocol: "Protocolo de conexão dos jogadores",
  monitoringPort: "Porta TCP de monitoramento (opcional)",
  maxPlayers: "Limite de jogadores (opcional)",
  estimatedRamMb: "RAM estimada (MB)",
  rconPort: "Porta administrativa RCON TCP (opcional)",
  rconPasswordEnv: "Nome da variável de ambiente da senha RCON (opcional)",
  startupTimeoutSeconds: "Timeout de início (s)",
  enabled: "Servidor habilitado",
};

const visibleFields: Key[] = [
  "name",
  "id",
  "game",
  "adapter",
  "description",
  "executablePath",
  "workingDirectory",
  "saveDirectory",
  "profiles",
  "args",
  "environmentReferences",
  "shutdownInput",
  "shutdownTimeoutSeconds",
  "autoShutdownAfterMinutes",
  "shutdownWarningMinutes",
  "startupGraceMinutes",
  "host",
  "publicHost",
  "gamePort",
  "gameProtocol",
  "monitoringPort",
  "maxPlayers",
  "estimatedRamMb",
  "rconPort",
  "rconPasswordEnv",
  "startupTimeoutSeconds",
  "enabled",
];

function slug(value: string): string {
  const result = value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9_-]+$/g, "")
    .slice(0, 48)
    .replace(/[-_]+$/g, "");
  return result.length >= 2 ? result : "server-01";
}

function initialDraft(existing?: Partial<ServerConfig>): Draft {
  return {
    game: "Project Zomboid",
    adapter: "generic",
    description: "",
    args: [],
    environmentReferences: {},
    shutdownTimeoutSeconds: 30,
    shutdownWarningMinutes: 5,
    startupGraceMinutes: 10,
    host: "127.0.0.1",
    estimatedRamMb: 1024,
    startupTimeoutSeconds: 180,
    enabled: true,
    ...existing,
  };
}

function failure(error: unknown): string {
  if (error instanceof z.ZodError) return error.issues.map((issue) => issue.message).join("; ");
  return error instanceof Error ? error.message : "Valor inválido.";
}

function numberParser(min: number, max: number, optional = false) {
  const schema = optionalNumber(min, max);
  return (input: string): Parsed => {
    if (optional && input.trim() === "") return { value: undefined };
    const parsed = schema.safeParse(input.trim());
    return parsed.success ? { value: parsed.data } : { error: `Informe um número inteiro entre ${min} e ${max}.` };
  };
}

export async function runServerWizard(
  service: ServerService,
  existing?: Partial<ServerConfig>,
): Promise<ServerConfig | undefined> {
  const editing = existing !== undefined;
  let draft = initialDraft(existing);
  intro(editing ? `Editar servidor · ${existing.name ?? existing.id}` : "Cadastrar servidor dedicado");

  const askText = async (key: Key, parser: Parser, placeholder?: string): Promise<boolean> => {
    let defaultInput =
      draft[key] === undefined
        ? ""
        : typeof draft[key] === "string"
          ? (draft[key] as string)
          : key === "profiles"
            ? JSON.stringify(draft[key], null, 2)
            : String(draft[key]);
    while (true) {
      const answer = await text({
        message: labels[key] ?? key,
        initialValue: defaultInput,
        ...(placeholder ? { placeholder } : {}),
      });
      if (isCancel(answer)) {
        cancel("Cadastro cancelado; nenhuma alteração foi salva.");
        return false;
      }
      const parsed = await parser(answer);
      if ("error" in parsed) {
        log.error(parsed.error);
        defaultInput = answer;
        continue;
      }
      draft = updateDraftField(draft, key, parsed.value);
      return true;
    }
  };

  const askSelect = async (key: Key, options: { value: string | boolean; label: string }[]): Promise<boolean> => {
    const answer = await select<string | boolean>({
      message: labels[key] ?? key,
      options,
      ...(draft[key] === undefined ? {} : { initialValue: draft[key] as string | boolean }),
    });
    if (isCancel(answer)) {
      cancel("Cadastro cancelado; nenhuma alteração foi salva.");
      return false;
    }
    draft = updateDraftField(draft, key, answer);
    if (key === "adapter")
      draft = updateDraftField(
        draft,
        "gameProtocol",
        answer === "project-zomboid" || answer === "enshrouded" ? "udp" : "tcp",
      );
    return true;
  };

  const askField = async (key: Key): Promise<boolean> => {
    switch (key) {
      case "name":
        return askText(key, (raw) => {
          const result = textValue(1, 80).safeParse(raw);
          return result.success ? { value: result.data } : { error: "O nome é obrigatório (até 80 caracteres)." };
        });
      case "id":
        return askText(
          key,
          (raw) => {
            const result = idValue.safeParse(raw.trim());
            if (!result.success) return { error: failure(result.error) };
            const registered = service.get(result.data);
            return registered && registered.id !== existing?.id
              ? { error: "Este ID já está em uso. Escolha outro identificador." }
              : { value: result.data };
          },
          "gerado automaticamente a partir do nome",
        );
      case "game":
        return askText(key, (raw) => {
          const result = textValue(1, 80).safeParse(raw);
          return result.success ? { value: result.data } : { error: "Informe um jogo (até 80 caracteres)." };
        });
      case "adapter":
        return askSelect(key, adapterOptions);
      case "gameProtocol":
        return askSelect(key, [
          { value: "tcp", label: "TCP" },
          { value: "udp", label: "UDP" },
        ]);
      case "enabled":
        return askSelect(key, [
          { value: true, label: "Sim" },
          { value: false, label: "Não" },
        ]);
      case "executablePath":
        return askText(
          key,
          async (raw) => {
            try {
              return { value: await service.validateExecutablePath(normalizeUserPath(raw)) };
            } catch (error) {
              return { error: failure(error) };
            }
          },
          "C:\\Games\\Server\\start.bat",
        );
      case "workingDirectory":
        return askText(
          key,
          async (raw) => {
            try {
              return { value: await service.validateWorkingDirectory(normalizeUserPath(raw)) };
            } catch (error) {
              return { error: failure(error) };
            }
          },
          "Enter usa a pasta do executável",
        );
      case "saveDirectory":
      case "logDirectory":
        return askText(key, (raw) => ({ value: raw.trim() || undefined }), "- para omitir");
      case "profiles":
        return askText(
          key,
          (raw) => {
            try {
              const result = z.array(serverLaunchProfileSchema).min(1).max(16).safeParse(JSON.parse(raw));
              return result.success ? { value: result.data } : { error: `Perfis inválidos: ${failure(result.error)}` };
            } catch {
              return { error: "Informe um array JSON de perfis ou use [] para criar o perfil padrão." };
            }
          },
          "[] para criar o perfil padrão",
        );
      case "description":
      case "publicHost":
      case "shutdownInput":
      case "rconPasswordEnv":
        return askText(
          key,
          (raw) => {
            if (raw.trim() === "" || raw.trim() === "-") return { value: undefined };
            const value = raw.trim();
            const max = key === "description" ? 500 : key === "shutdownInput" ? 256 : 255;
            if (value.length > max || (key === "shutdownInput" && /[\0\r\n]/.test(value)))
              return { error: `Valor inválido para ${labels[key]}. Use - para limpar.` };
            if (key === "rconPasswordEnv" && !/^[A-Z][A-Z0-9_]{1,63}$/.test(value))
              return { error: "Use o nome de uma variável, por exemplo PZ_RCON_PASSWORD; não informe a senha." };
            return { value };
          },
          "- para deixar vazio",
        );
      case "args":
      case "environmentReferences":
        return askText(
          key,
          (raw) => {
            try {
              const value = JSON.parse(raw);
              const schema = key === "args" ? z.array(z.string().max(512)).max(64) : z.record(z.string(), z.string());
              const result = schema.safeParse(value);
              return result.success ? { value: result.data } : { error: `JSON inválido: ${failure(result.error)}` };
            } catch {
              return { error: "JSON inválido. Revise somente este campo." };
            }
          },
          key === "args" ? "[]" : "{}",
        );
      case "shutdownTimeoutSeconds":
        return askText(key, numberParser(5, 300));
      case "autoShutdownAfterMinutes":
        return askText(key, numberParser(10, 1440, true), "- para desativar");
      case "shutdownWarningMinutes":
        return askText(key, numberParser(1, 30));
      case "startupGraceMinutes":
        return askText(key, numberParser(1, 60));
      case "gamePort":
      case "monitoringPort":
        return askText(key, numberParser(1, 65535, true), "- para omitir");
      case "maxPlayers":
        return askText(key, numberParser(1, 10000, true), "- para omitir");
      case "estimatedRamMb":
        return askText(key, numberParser(128, 262144));
      case "rconPort":
        return askText(key, numberParser(1, 65535, true), "- para omitir");
      case "startupTimeoutSeconds":
        return askText(key, numberParser(5, 900));
      case "host":
        return askText(key, (raw) => {
          const value = raw.trim();
          return value.length > 0 && value.length <= 255 ? { value } : { error: "Informe um host local válido." };
        });
    }
  };

  for (const field of visibleFields) {
    if (editing && field === "id") continue;
    if (field === "workingDirectory" && !existing && draft["executablePath"] && !draft["workingDirectory"]) {
      draft = updateDraftField(draft, "workingDirectory", path.dirname(String(draft["executablePath"])));
    }
    if (field === "id" && !editing && draft["name"] && !draft["id"])
      draft = updateDraftField(draft, "id", slug(String(draft["name"])));
    if (!(await askField(field))) return undefined;
    if (field === "name" && !editing && !draft["id"])
      draft = updateDraftField(draft, "id", slug(String(draft["name"])));
    if (field === "executablePath" && !editing && !draft["workingDirectory"]) {
      draft = updateDraftField(draft, "workingDirectory", path.dirname(String(draft["executablePath"])));
    }
  }

  while (true) {
    let validated: ServerConfig;
    try {
      validated = await service.validate(draft);
    } catch (error) {
      const message = failure(error);
      log.error(message);
      const issue = error instanceof z.ZodError ? error.issues[0] : undefined;
      let candidate = issue?.path[0] as Key | undefined;
      if (candidate === "autoShutdownAfterMinutes" && draft["adapter"] === "project-zomboid") {
        if (!draft["rconPort"]) candidate = "rconPort";
        else if (!draft["rconPasswordEnv"]) candidate = "rconPasswordEnv";
      }
      const editable =
        candidate && visibleFields.includes(candidate) && !(editing && candidate === "id") ? candidate : undefined;
      if (!editable) {
        const choice = await select<Key | "cancel">({
          message: "Revise a configuração",
          options: [
            ...visibleFields
              .filter((field) => !(editing && field === "id"))
              .map((field) => ({ value: field, label: labels[field] ?? field })),
            { value: "cancel", label: "Cancelar sem salvar" },
          ] as never,
        });
        if (isCancel(choice) || choice === "cancel") {
          cancel("Nenhuma alteração foi salva.");
          return undefined;
        }
        if (!(await askField(choice as Key))) return undefined;
        continue;
      }
      if (!(await askField(editable))) return undefined;
      continue;
    }
    const summary = Object.entries(validated)
      .map(
        ([key, value]) =>
          `${labels[key as Key] ?? key}: ${Array.isArray(value) || (typeof value === "object" && value !== null) ? JSON.stringify(value) : (value ?? "—")}`,
      )
      .join("\n");
    note(summary, "Resumo para confirmação");
    const action = await select({
      message: "O que deseja fazer?",
      options: [
        { value: "save", label: "Salvar cadastro" },
        { value: "edit", label: "Editar um campo" },
        { value: "cancel", label: "Cancelar sem salvar" },
      ],
    });
    if (isCancel(action) || action === "cancel") {
      cancel("Nenhuma alteração foi salva.");
      return undefined;
    }
    if (action === "save") {
      outro(editing ? "Cadastro atualizado." : "Cadastro pronto para salvar.");
      return validated;
    }
    const field = await select({
      message: "Escolha o campo que deseja editar",
      options: visibleFields
        .filter((key) => !(editing && key === "id"))
        .map((key) => ({ value: key, label: labels[key] ?? key })) as never,
    });
    if (isCancel(field)) {
      cancel("Nenhuma alteração foi salva.");
      return undefined;
    }
    if (!(await askField(field as Key))) return undefined;
  }
}

export function suggestServerId(name: string): string {
  return slug(name);
}
