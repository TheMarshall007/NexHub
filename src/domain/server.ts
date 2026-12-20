import { z } from "zod";

export const serverStateSchema = z.enum([
  "OFFLINE",
  "STARTING",
  "RUNNING",
  "ONLINE",
  "STOPPING",
  "RESTARTING",
  "ERROR",
  "MAINTENANCE",
  "UNKNOWN",
]);

export const serverLaunchProfileSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,79}$/),
  name: z.string().trim().min(1).max(80),
  executablePath: z.string().min(1),
  workingDirectory: z.string().min(1),
  saveDirectory: z.string().max(1024).optional(),
  args: z.array(z.string().max(512)).max(64).default([]),
});

export type ServerLaunchProfile = z.infer<typeof serverLaunchProfileSchema>;

const serverConfigInputSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,47}$/),
    name: z.string().trim().min(1).max(80),
    game: z.string().trim().min(1).max(80),
    adapter: z.enum(["generic", "project-zomboid", "enshrouded"]),
    description: z.string().max(500).default(""),
    executablePath: z.string().min(1),
    workingDirectory: z.string().min(1),
    saveDirectory: z.string().max(1024).optional(),
    profiles: z.array(serverLaunchProfileSchema).min(1).max(16).optional(),
    logDirectory: z.string().max(1024).optional(),
    args: z.array(z.string().max(512)).max(64).default([]),
    environmentReferences: z.record(z.string(), z.string()).default({}),
    shutdownInput: z.string().max(256).optional(),
    shutdownTimeoutSeconds: z.number().int().min(5).max(300).default(30),
    autoShutdownAfterMinutes: z.number().int().min(10).max(1440).optional(),
    shutdownWarningMinutes: z.number().int().min(1).max(30).default(5),
    startupGraceMinutes: z.number().int().min(1).max(60).default(10),
    host: z.string().default("127.0.0.1"),
    publicHost: z.string().max(255).optional(),
    gamePort: z.number().int().min(1).max(65535).optional(),
    gameProtocol: z.enum(["tcp", "udp"]).optional(),
    monitoringPort: z.number().int().min(1).max(65535).optional(),
    /** Legacy JSON/database field. New callers should use gamePort. */
    port: z.number().int().min(1).max(65535).optional(),
    maxPlayers: z.number().int().min(1).max(10000).optional(),
    estimatedRamMb: z.number().int().min(128).max(262144).default(1024),
    rconPort: z.number().int().min(1).max(65535).optional(),
    rconPasswordEnv: z
      .string()
      .regex(/^[A-Z][A-Z0-9_]{1,63}$/)
      .optional(),
    startupTimeoutSeconds: z.number().int().min(5).max(900).default(180),
    enabled: z.boolean().default(true),
  })
  .superRefine((server, context) => {
    const profileIds = new Set<string>();
    const profileNames = new Set<string>();
    for (const [index, profile] of (server.profiles ?? []).entries()) {
      if (profileIds.has(profile.id)) {
        context.addIssue({ code: "custom", path: ["profiles", index, "id"], message: "ID de perfil duplicado." });
      }
      profileIds.add(profile.id);
      const normalizedName = profile.name.toLocaleLowerCase("pt-BR");
      if (profileNames.has(normalizedName)) {
        context.addIssue({
          code: "custom",
          path: ["profiles", index, "name"],
          message: "Os nomes dos mundos devem ser únicos neste servidor.",
        });
      }
      profileNames.add(normalizedName);
      if (/\.(bat|cmd|ps1)$/i.test(profile.executablePath) && profile.args.length > 0) {
        context.addIssue({
          code: "custom",
          path: ["profiles", index, "args"],
          message: "Launchers de script devem carregar seus argumentos diretamente.",
        });
      }
    }
    const reservedEnvironment = new Set([
      "PATH",
      "COMSPEC",
      "SYSTEMROOT",
      "WINDIR",
      "TEMP",
      "TMP",
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
      "PROGRAMDATA",
    ]);
    for (const [key, source] of Object.entries(server.environmentReferences)) {
      if (
        !/^[A-Z_][A-Z0-9_]{0,63}$/.test(key) ||
        reservedEnvironment.has(key) ||
        key.startsWith("DISCORD_") ||
        key.startsWith("SERVERDOCK_") ||
        !/^[A-Z_][A-Z0-9_]{0,63}$/.test(source)
      ) {
        context.addIssue({
          code: "custom",
          path: ["environmentReferences", key],
          message: "Referência de variável de ambiente inválida ou reservada.",
        });
      }
    }
    if (server.shutdownInput && /[\0\r\n]/.test(server.shutdownInput)) {
      context.addIssue({
        code: "custom",
        path: ["shutdownInput"],
        message: "A instrução de encerramento deve ser uma única linha.",
      });
    }
    if (
      server.autoShutdownAfterMinutes !== undefined &&
      !(
        (server.adapter === "project-zomboid" && server.rconPort && server.rconPasswordEnv) ||
        (server.adapter === "enshrouded" && server.gamePort !== undefined)
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["autoShutdownAfterMinutes"],
        message: "Desligamento por inatividade requer RCON configurado e confiável.",
      });
    }
    if (server.adapter === "enshrouded" && server.gameProtocol !== undefined && server.gameProtocol !== "udp") {
      context.addIssue({
        code: "custom",
        path: ["gameProtocol"],
        message: "Enshrouded utiliza UDP para conexões e consulta.",
      });
    }
    const hasRcon = server.rconPort !== undefined || server.rconPasswordEnv !== undefined;
    if (hasRcon && server.adapter !== "project-zomboid") {
      context.addIssue({
        code: "custom",
        path: ["rconPort"],
        message: "RCON está disponível somente no adaptador de Project Zomboid.",
      });
    }
    if (server.adapter === "project-zomboid" && hasRcon && (!server.rconPort || !server.rconPasswordEnv)) {
      context.addIssue({
        code: "custom",
        path: ["rconPort"],
        message: "Informe a porta RCON e o nome da variável local que contém a senha.",
      });
    }
    if (server.rconPort !== undefined && server.monitoringPort === server.rconPort) {
      context.addIssue({
        code: "custom",
        path: ["monitoringPort"],
        message: "A porta de monitoramento TCP deve ser diferente da porta administrativa RCON.",
      });
    }
  });

export const serverConfigSchema = serverConfigInputSchema.transform(({ port, ...server }) => {
  const profiles = server.profiles
    ? [
        {
          ...server.profiles[0]!,
          executablePath: server.executablePath,
          workingDirectory: server.workingDirectory,
          args: server.args,
        },
        ...server.profiles.slice(1),
      ]
    : [
      {
        id: `default-${server.id}`,
        name: server.name,
        executablePath: server.executablePath,
        workingDirectory: server.workingDirectory,
        ...(server.saveDirectory === undefined ? {} : { saveDirectory: server.saveDirectory }),
        args: server.args,
      },
    ];
  return {
    ...server,
    profiles,
    gamePort: server.gamePort ?? port,
    gameProtocol:
      server.gameProtocol ?? (server.adapter === "project-zomboid" || server.adapter === "enshrouded" ? "udp" : "tcp"),
  };
});

export type ServerConfig = z.infer<typeof serverConfigSchema>;
export type ServerConfigInput = z.input<typeof serverConfigSchema>;
export type ServerState = z.infer<typeof serverStateSchema>;

export interface ServerProfileRestoreOrigin {
  backupId: string;
  backupName: string;
  backupCreatedAt: string;
  restoredAt: string;
}

export interface ServerRecord extends Omit<ServerConfig, "profiles"> {
  profiles: (ServerConfig["profiles"][number] & { restoreOrigin?: ServerProfileRestoreOrigin })[];
  state: ServerState;
  createdAt: string;
  updatedAt: string;
}
