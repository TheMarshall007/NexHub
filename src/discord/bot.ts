import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  MessageFlags,
  StringSelectMenuBuilder,
  type NewsChannel,
  type TextChannel,
} from "discord.js";
import { randomUUID } from "node:crypto";
import type { ServerRepository } from "../db/server-repository.js";
import type { ProcessManager } from "../services/process-manager.js";
import type { BackupService } from "../services/backup-service.js";
import type { NotificationService } from "../services/notification-service.js";
import type { ServerRecord } from "../domain/server.js";
import { config } from "../config.js";
import { logger } from "../logging/logger.js";
import { getHostSnapshot } from "../host/resources.js";
import { IdleShutdownService } from "../services/idle-shutdown.js";
import { DiscordStartNotificationService } from "../services/discord-start-notifications.js";
import { profileForServer } from "../services/server-profiles.js";
import { followActiveProgress, formatBackupProgress } from "../services/operation-progress.js";
import { createServerDashboardEmbed } from "./server-dashboard.js";
import { hasDiscordAccess, type DiscordAccess } from "./permissions.js";

let lastPanelFingerprint: string | undefined;
const pendingBackupProfiles = new Map<
  string,
  { serverId: string; userId: string; displayName: string | null; expiresAt: number }
>();

function access(interaction: { user: { id: string }; member: unknown }, required: DiscordAccess): boolean {
  const member = interaction.member as {
    roles?: { cache?: { keys(): IterableIterator<string> } } | string[];
  };
  const memberRoleIds = Array.isArray(member.roles) ? member.roles : [...(member.roles?.cache?.keys() ?? [])];
  const policy =
    config.channel === "development"
      ? {
          adminUserIds: [],
          adminRoleIds: config.adminRoleIds,
          managerRoleIds: [],
          viewerRoleIds: [],
        }
      : config;
  return hasDiscordAccess(interaction.user.id, memberRoleIds, required, policy);
}

function isAdmin(interaction: { user: { id: string }; member: unknown }): boolean {
  return access(interaction, "admin");
}

function canRead(interaction: { user: { id: string }; member: unknown }): boolean {
  return access(interaction, "read");
}

function canStart(interaction: { user: { id: string }; member: unknown }): boolean {
  return access(interaction, "manage");
}

function canManage(interaction: { user: { id: string }; member: unknown }): boolean {
  return access(interaction, "manage");
}

function requiredAccess(interaction: {
  commandName?: string;
  customId?: string;
  isAutocomplete(): boolean;
  isChatInputCommand(): boolean;
}): DiscordAccess | undefined {
  if (interaction.isAutocomplete() || interaction.isChatInputCommand()) {
    switch (interaction.commandName) {
      case "servers":
      case "status":
      case "connect":
      case "players":
      case "uptime":
        return "read";
      case "host":
        return "manage";
      case "admin":
        return "admin";
      default:
        return "manage";
    }
  }
  const id = interaction.customId ?? "";
  if (
    id.startsWith("sd:profile:") ||
    id.startsWith("sd:restore:") ||
    id.startsWith("sd:rc:") ||
    id.startsWith("sd:action:")
  )
    return "manage";
  if (id === "sd:host") return "manage";
  if (id.startsWith("sd:")) return "read";
  return undefined;
}

function recordPermissionDenial(
  repository: ServerRepository,
  notificationService: NotificationService | undefined,
  action: string,
  serverId: string | null,
  actorId: string,
): void {
  const server = serverId ? repository.get(serverId) : undefined;
  notificationService?.event({
    ...(server ? { server } : { serverId }),
    serverId,
    action: "Permissão negada · " + action,
    source: "discord",
    actor: actorId,
    status: "failed",
    message: "O pedido não foi executado porque o usuário não tem a permissão necessária.",
  });
}

async function queryPlayersWithNotification(
  processManager: ProcessManager,
  notificationService: NotificationService | undefined,
  server: ServerRecord,
  actorId: string,
): Promise<{ players: string[] | null; supported: boolean }> {
  const operationId = notificationService?.begin(server, "Consultar jogadores", "discord", actorId);
  try {
    const supported = processManager.supportsPlayerList(server);
    const players = supported ? await processManager.getPlayers(server) : null;
    const status = !supported ? "warning" : players === null ? "failed" : "success";
    const message = !supported
      ? "Este servidor não oferece consulta de jogadores."
      : players === null
        ? "Não foi possível consultar os jogadores."
        : `Consulta concluída: ${players.length} jogador(es) conectado(s).`;
    if (operationId) notificationService?.finish(operationId, status, message);
    return { players, supported };
  } catch (error) {
    if (operationId)
      notificationService?.finish(
        operationId,
        "failed",
        error instanceof Error ? error.message : "Falha ao consultar os jogadores.",
      );
    throw error;
  }
}

function profileSelection(server: ServerRecord, action: "start" | "backup", token?: string) {
  return [
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`sd:profile:${action}:${server.id}${token ? `:${token}` : ""}`)
        .setPlaceholder("Selecione o mundo")
        .setMinValues(1)
        .setMaxValues(1)
        .addOptions(
          server.profiles.slice(0, 25).map((profile) => ({
            label: profile.name.slice(0, 100),
            description: `Mundo de ${server.name}`.slice(0, 100),
            value: profile.id,
          })),
        ),
    ),
  ];
}

function backupSelection(server: ServerRecord, backups: ReturnType<BackupService["list"]>) {
  return [
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`sd:restore:${server.id}`)
        .setPlaceholder("Selecione o backup para restaurar")
        .setMinValues(1)
        .setMaxValues(1)
        .addOptions(
          backups.slice(0, 25).map((backup) => ({
            label:
              `${backup.displayName || backup.profileName} · ${new Date(backup.createdAt).toLocaleDateString("pt-BR")}`.slice(
                0,
                100,
              ),
            description:
              `${backup.kind === "restore-safety" ? "Cópia de segurança" : "Backup"} · ${(backup.sizeBytes / 1024 ** 2).toFixed(1)} MB`.slice(
                0,
                100,
              ),
            value: backup.id,
          })),
        ),
    ),
  ];
}

function formatBackupResult(name: string, result: Awaited<ReturnType<BackupService["create"]>>): string {
  const size =
    result.backup.sizeBytes >= 1024 * 1024
      ? `${(result.backup.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
      : `${(result.backup.sizeBytes / 1024).toFixed(0)} KB`;
  const createdAt = new Date(result.backup.createdAt).toLocaleString("pt-BR");
  return [
    `${result.backup.displayName ? `**${result.backup.displayName}** · ` : ""}Backup de **${name}** concluído · ${size} · ${createdAt}.`,
    `Foram removidos ${result.removedOlderBackups} backup(s) antigo(s).`,
    result.retentionWarning,
  ]
    .filter(Boolean)
    .join("\n");
}

function formatBackupList(
  serverName: string,
  backups: ReturnType<BackupService["list"]>,
  profiles: ServerRecord["profiles"],
): string {
  const originLines = profiles.flatMap((profile) =>
    profile.restoreOrigin
      ? [
          `Última restauração · **${profile.name}**: **${profile.restoreOrigin.backupName}** (cópia de ${new Date(profile.restoreOrigin.backupCreatedAt).toLocaleString("pt-BR")}; restaurada em ${new Date(profile.restoreOrigin.restoredAt).toLocaleString("pt-BR")}).`,
        ]
      : [],
  );
  if (!backups.length) {
    return [`Nenhum backup encontrado para **${serverName}**.`, ...originLines].join("\n").slice(0, 1950);
  }
  const lines = backups.slice(0, 18).map((backup) => {
    const size =
      backup.sizeBytes >= 1024 ** 3
        ? `${(backup.sizeBytes / 1024 ** 3).toFixed(1)} GB`
        : `${(backup.sizeBytes / 1024 ** 2).toFixed(1)} MB`;
    const date = new Date(backup.createdAt).toLocaleString("pt-BR");
    return `• **${backup.displayName || backup.profileName}** · ${date} · ${size}${backup.kind === "restore-safety" ? " · cópia de segurança" : ""}`;
  });
  return [
    `Backups de **${serverName}**:`,
    ...originLines,
    ...lines,
    backups.length > lines.length ? `… e mais ${backups.length - lines.length}.` : "",
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 1950);
}

function formatRestoreResult(
  result: Awaited<ReturnType<BackupService["restore"]>>,
  createSafetyBackup: boolean,
): string {
  const safety = result.safetyBackup
    ? ` Cópia de segurança do estado anterior criada em ${new Date(result.safetyBackup.createdAt).toLocaleString("pt-BR")}.`
    : createSafetyBackup
      ? " Não havia save atual para copiar."
      : " A restauração foi concluída sem cópia de segurança do save anterior e não poderá ser desfeita sem outro backup.";
  return `Mundo **${result.backup.profileName}** restaurado. O servidor permaneceu offline.${safety}${result.warning ? ` ${result.warning}` : ""}`;
}

async function startFromDiscord(
  repository: ServerRepository,
  processManager: ProcessManager,
  backupService: BackupService,
  notifications: DiscordStartNotificationService,
  notificationService: NotificationService | undefined,
  server: ServerRecord,
  profileId: string | undefined,
  requesterId: string,
  editOriginal: (content: string) => Promise<void>,
): Promise<void> {
  const profile = profileForServer(server, profileId);
  const operationId = notificationService?.begin(server, "start", "discord", requesterId, profile.name);
  const reminderMessages = notificationService?.remind(server, profile.id, "antes da inicialização") ?? [];
  const requestId = notifications.createRequest(server.id, profile.id, requesterId, editOriginal);
  await notifications.sendAccepted(requestId, reminderMessages);
  try {
    await processManager.start(server, requesterId, profile.id);
  } catch (error) {
    const activeProgress = backupService.getProgress(server.id);
    if (activeProgress) {
      if (operationId)
        notificationService?.finish(
          operationId,
          "failed",
          `Início bloqueado por ${activeProgress.action} em andamento (${activeProgress.percent}%).`,
        );
      const reason = "⛔ Início bloqueado porque há um backup ou restauração ativo.";
      await notifications.failRequest(requestId, `${reason} ${formatBackupProgress(activeProgress)}`);
      await followActiveProgress(backupService, server.id, editOriginal, reason, activeProgress);
      return;
    }
    if (operationId)
      notificationService?.finish(
        operationId,
        "failed",
        error instanceof Error ? error.message : "Falha ao iniciar o servidor.",
      );
    await notifications.failRequest(requestId, error instanceof Error ? error.message : "Falha ao iniciar o servidor.");
    return;
  }
  await notifications.reconcileRequest(requestId);
  const finalState = repository.get(server.id)?.state;
  if (operationId)
    notificationService?.finish(
      operationId,
      finalState === "ONLINE" ? "success" : "unconfirmed",
      finalState === "ONLINE"
        ? "Servidor confirmado ONLINE."
        : `Estado ${finalState ?? "desconhecido"}; inicialização não confirmada.`,
    );
  repository.audit("discord.server.start.request-processed", server.id, requesterId, {
    requestId,
    profileId: profile.id,
  });
}

export function createBot(
  repository: ServerRepository,
  processManager: ProcessManager,
  backupService: BackupService,
  notificationService?: NotificationService,
): Client {
  if (!config.discordToken || !config.guildId)
    throw new Error("Configure DISCORD_TOKEN e DISCORD_GUILD_ID para iniciar o bot.");
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  let discordWasReady = false;
  const markDiscordReady = () => {
    if (discordWasReady) return;
    if (client.user)
      notificationService?.event({
        action: "Discord reconectado",
        source: "system",
        actor: "NexHost",
        status: "info",
        message: "A conexão do bot com o Discord foi restabelecida.",
      });
    discordWasReady = true;
  };
  client.on(Events.ClientReady, markDiscordReady);
  client.on(Events.ShardResume, markDiscordReady);
  client.on(Events.ShardDisconnect, () => {
    if (discordWasReady)
      notificationService?.event({
        action: "Discord desconectado",
        source: "system",
        actor: "NexHost",
        status: "warning",
        message: "A conexão do bot com o Discord foi interrompida.",
      });
    discordWasReady = false;
  });
  const idleShutdown = new IdleShutdownService(repository, processManager, async (message) => {
    if (!config.statusChannelId) return;
    const channel = await client.channels.fetch(config.statusChannelId);
    if (channel?.isTextBased() && "send" in channel)
      await channel.send({ content: message, allowedMentions: { parse: [] } });
  });
  const startNotifications = new DiscordStartNotificationService(
    repository,
    processManager,
    async (userId, content) => {
      const user = await client.users.fetch(userId);
      await user.send({ content, allowedMentions: { parse: [] } });
    },
  );

  client.once(Events.ClientReady, (readyClient) => {
    logger.info({ user: readyClient.user.tag }, "NexHost conectado ao Discord");
    void startNotifications.reconcilePending();
    setInterval(
      () =>
        void idleShutdown
          .tick()
          .catch((error: unknown) => logger.warn({ err: error }, "Falha na política de inatividade")),
      60_000,
    ).unref();
    if (config.statusChannelId && config.channel === "stable") {
      repository.setPanel(config.guildId!, config.statusChannelId, repository.getPanel()?.messageId ?? null);
      void updatePanel(client, repository, processManager);
      setInterval(() => void updatePanel(client, repository, processManager), config.panelUpdateSeconds * 1000).unref();
    }
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.inGuild() || interaction.guildId !== config.guildId) {
      if (interaction.isRepliable())
        await interaction.reply({
          content: "Este bot não está habilitado neste servidor Discord.",
          flags: MessageFlags.Ephemeral,
        });
      return;
    }

    notificationService?.rememberDiscordActor(
      interaction.user.id,
      interaction.user.globalName ?? interaction.user.username,
      interaction.user.username,
    );

    const required = requiredAccess(interaction);
    const authorized =
      required === "admin"
        ? isAdmin(interaction)
        : required === "manage"
          ? canManage(interaction)
          : required === "read"
            ? canRead(interaction)
            : true;
    if (required && !authorized) {
      const label = interaction.isAutocomplete()
        ? interaction.commandName
        : interaction.isChatInputCommand()
          ? interaction.commandName
          : interaction.isMessageComponent()
            ? interaction.customId
            : "componente";
      const serverId =
        interaction.isChatInputCommand() || interaction.isAutocomplete()
          ? interaction.options.getString("servidor")
          : interaction.isMessageComponent()
            ? interaction.customId.startsWith("sd:profile:backup:")
              ? (interaction.customId.split(":")[3] ?? null)
              : (interaction.customId.split(":").at(-1) ?? null)
            : null;
      if (interaction.isAutocomplete()) {
        await interaction.respond([]);
      } else if (interaction.isRepliable()) {
        repository.audit("discord.permission.denied", serverId, interaction.user.id, { action: label, required });
        recordPermissionDenial(repository, notificationService, String(label), serverId, interaction.user.id);
        await interaction.reply({
          content:
            required === "read"
              ? "Seu cargo não tem permissão para consultar o NexHost."
              : "Seu cargo não tem permissão para esta ação do NexHost.",
          flags: MessageFlags.Ephemeral,
        });
      }
      return;
    }

    if (interaction.isAutocomplete()) {
      const focused = interaction.options.getFocused(true);
      const typed = focused.value.toLocaleLowerCase("pt-BR");
      if (focused.name === "mundo") {
        const serverId = interaction.options.getString("servidor");
        const server = serverId ? repository.get(serverId) : undefined;
        const options = (server?.profiles ?? [])
          .filter((profile) => profile.name.toLocaleLowerCase("pt-BR").includes(typed))
          .slice(0, 25)
          .map((profile) => ({ name: profile.name, value: profile.id }));
        await interaction.respond(options);
      } else if (focused.name === "backup") {
        const serverId = interaction.options.getString("servidor");
        const options = (serverId ? backupService.list(serverId) : [])
          .filter((backup) =>
            `${backup.displayName ?? ""} ${backup.profileName} ${backup.createdAt}`
              .toLocaleLowerCase("pt-BR")
              .includes(typed),
          )
          .slice(0, 25)
          .map((backup) => ({
            name: `${backup.displayName || backup.profileName} · ${new Date(backup.createdAt).toLocaleDateString("pt-BR")}`.slice(
              0,
              100,
            ),
            value: backup.id,
          }));
        await interaction.respond(options);
      } else {
        const options = repository
          .list()
          .filter((server) => server.name.toLocaleLowerCase("pt-BR").includes(typed) || server.id.includes(typed))
          .slice(0, 25)
          .map((server) => ({ name: `${server.name} · ${server.state}`, value: server.id }));
        await interaction.respond(options);
      }
      return;
    }

    if (!interaction.isChatInputCommand()) return;
    try {
      if (interaction.commandName === "servers") {
        const entries = repository
          .list()
          .filter((server) => server.enabled)
          .map((server) => `• **${server.name}** (${server.game}) — ${server.state}`);
        await interaction.reply({
          content: entries.length ? entries.join("\n").slice(0, 1900) : "Nenhum servidor disponível.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (interaction.commandName === "host") {
        const [host, resources] = await Promise.all([getHostSnapshot(), processManager.getResourceSnapshot()]);
        await interaction.reply({
          content: `Host disponível · CPU ${host.cpuPercent.toFixed(0)}% · RAM livre ${host.freeMemoryMb}/${host.totalMemoryMb} MB · ${resources.reservedForStartupMb} MB reservados para inicializações · mínimo livre ${resources.minimumFreeMemoryMb} MB · ${resources.availableForNewStartMb} MB disponíveis para novas inicializações · disco livre ${host.freeDiskMb} MB · ${processManager.activeCount} processos gerenciados.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (interaction.commandName === "admin") {
        if (!canManage(interaction)) {
          repository.audit("discord.denied.admin", null, interaction.user.id, {
            subcommand: interaction.options.getSubcommand(),
          });
          await interaction.reply({
            content: "Você não tem autorização administrativa.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        if (interaction.options.getSubcommand() === "painel") {
          await updatePanel(client, repository, processManager);
          await interaction.reply({ content: "Atualização do painel solicitada.", flags: MessageFlags.Ephemeral });
        } else {
          const entries = repository.list().map((server) => `• ${server.id} · ${server.name} · ${server.state}`);
          await interaction.reply({
            content: entries.length ? entries.join("\n").slice(0, 1900) : "Nenhum servidor cadastrado.",
            flags: MessageFlags.Ephemeral,
          });
        }
        return;
      }

      const id = interaction.options.getString("servidor", true);
      const server = repository.get(id);
      if (!server || !server.enabled) {
        await interaction.reply({ content: "Servidor não encontrado ou desabilitado.", flags: MessageFlags.Ephemeral });
        return;
      }
      if (interaction.commandName === "backup-rename") {
        const backupId = interaction.options.getString("backup", true);
        const displayName = interaction.options.getString("nome")?.trim() || null;
        try {
          const renamed = backupService.rename(server.id, backupId, displayName, interaction.user.id);
          await interaction.reply({
            content: displayName
              ? `Backup renomeado para **${renamed.displayName}**.`
              : "Nome personalizado removido; a identificação automática será usada.",
            flags: MessageFlags.Ephemeral,
            allowedMentions: { parse: [] },
          });
        } catch (error) {
          await interaction.reply({
            content: error instanceof Error ? error.message : "Não foi possível renomear o backup.",
            flags: MessageFlags.Ephemeral,
          });
        }
        return;
      }
      if (interaction.commandName === "backup-pin") {
        if (!canManage(interaction)) {
          recordPermissionDenial(repository, notificationService, "backup-pin", id, interaction.user.id);
          await interaction.reply({ content: "Somente gerentes e administradores podem fixar backups.", flags: MessageFlags.Ephemeral });
          return;
        }
        const backupId = interaction.options.getString("backup", true);
        const pinned = interaction.options.getBoolean("fixado", true);
        try {
          const backup = backupService.pin(server.id, backupId, pinned, interaction.user.id);
          await interaction.reply({
            content: pinned
              ? `Backup **${backup.displayName ?? backup.profileName}** fixado. Ele fica fora do limite de retenção e protegido contra exclusão.`
              : `Backup **${backup.displayName ?? backup.profileName}** liberado para retenção e exclusão manual.`,
            flags: MessageFlags.Ephemeral,
          });
        } catch (error) {
          await interaction.reply({ content: error instanceof Error ? error.message : "Não foi possível alterar a fixação.", flags: MessageFlags.Ephemeral });
        }
        return;
      }
      if (interaction.commandName === "backups") {
        if (!canManage(interaction)) {
          repository.audit("discord.denied.backups", id, interaction.user.id);
          recordPermissionDenial(repository, notificationService, "backups", id, interaction.user.id);
          await interaction.reply({
            content: "Somente gerentes e administradores podem listar backups.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        const profileId = interaction.options.getString("mundo") ?? undefined;
        await interaction.reply({
          content: formatBackupList(
            server.name,
            backupService.list(server.id, profileId),
            server.profiles.filter((profile) => !profileId || profile.id === profileId),
          ),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (interaction.commandName === "restore") {
        if (!canManage(interaction)) {
          repository.audit("discord.denied.restore", id, interaction.user.id);
          recordPermissionDenial(repository, notificationService, "restore", id, interaction.user.id);
          await interaction.reply({
            content: "Somente gerentes e administradores podem restaurar backups.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        const profileId = interaction.options.getString("mundo") ?? undefined;
        const backups = backupService.list(server.id, profileId);
        if (!backups.length) {
          await interaction.reply({
            content: `Nenhum backup disponível para **${server.name}**${profileId ? " neste mundo" : ""}.`,
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        await interaction.reply({
          content: `Escolha o backup para **${server.name}**. O servidor precisa estar confirmado OFFLINE; depois você escolhe se cria uma cópia de segurança do save atual.`,
          components: backupSelection(server, backups),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (interaction.commandName === "backup") {
        if (!canManage(interaction)) {
          repository.audit("discord.denied.backup", id, interaction.user.id);
          recordPermissionDenial(repository, notificationService, "backup", id, interaction.user.id);
          await interaction.reply({
            content: "Somente gerentes e administradores podem criar backups.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        const profileId = interaction.options.getString("mundo") ?? undefined;
        const displayName = interaction.options.getString("nome")?.trim() || null;
        if (!profileId && server.profiles.length > 1) {
          const token = randomUUID().replaceAll("-", "").slice(0, 12);
          for (const [pendingToken, pending] of pendingBackupProfiles) {
            if (pending.expiresAt <= Date.now()) pendingBackupProfiles.delete(pendingToken);
          }
          pendingBackupProfiles.set(token, {
            serverId: server.id,
            userId: interaction.user.id,
            displayName,
            expiresAt: Date.now() + 10 * 60 * 1000,
          });
          await interaction.reply({
            content: `Escolha o mundo de **${server.name}** para criar o backup. O servidor precisa estar OFFLINE.`,
            components: profileSelection(server, "backup", token),
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
          const profile = server.profiles.find((item) => item.id === (profileId ?? server.profiles[0]?.id));
          if (!profile) throw new Error("O mundo selecionado não pertence a este servidor.");
          let lastProgressUpdate = 0;
          let progressUpdates = Promise.resolve();
          const result = await processManager.withOfflineServerLock(server.id, () =>
            backupService.create(
              server.id,
              profile.id,
              interaction.user.id,
              (progress) => {
                if (Date.now() - lastProgressUpdate < 1200 && progress.percent < 100) return;
                lastProgressUpdate = Date.now();
                progressUpdates = progressUpdates
                  .then(() => interaction.editReply(formatBackupProgress(progress)))
                  .then(() => undefined)
                  .catch(() => undefined);
              },
              displayName,
            ),
          );
          await progressUpdates;
          await interaction.editReply(formatBackupResult(profile.name, result));
        } catch (error) {
          const reason = "⏳ Já existe um backup ou restauração em andamento para este servidor.";
          if (
            !(await followActiveProgress(
              backupService,
              server.id,
              (content) => interaction.editReply({ content, allowedMentions: { parse: [] } }),
              reason,
            ))
          )
            await interaction.editReply(
              error instanceof Error ? error.message : "Não foi possível concluir a solicitação.",
            );
        }
        return;
      }
      if (interaction.commandName === "status") {
        const activeProfileId = repository.getManagedProcess(id)?.profileId;
        const activeProfileName = server.profiles.find((profile) => profile.id === activeProfileId)?.name;
        await interaction.reply({
          content: `**${server.name}** — ${server.state}${activeProfileName ? `\nMundo ativo: ${activeProfileName}` : ""}\nJogo: ${server.game}${server.gamePort ? `\nConexão: ${server.publicHost ?? server.host}:${server.gamePort}/${server.gameProtocol.toUpperCase()}` : "\nConexão: não configurada"}`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (interaction.commandName === "connect") {
        const address = server.publicHost ?? server.host;
        await interaction.reply({
          content: server.gamePort
            ? `**${server.name}**\nEndereço: \`${address}:${server.gamePort}/${server.gameProtocol.toUpperCase()}\``
            : "As informações de conexão não foram cadastradas.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (interaction.commandName === "players") {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const { players, supported } = await queryPlayersWithNotification(
          processManager,
          notificationService,
          server,
          interaction.user.id,
        );
        await interaction.editReply({
          content: formatPlayerList(players, supported),
          allowedMentions: { parse: [] },
        });
        return;
      }
      if (interaction.commandName === "uptime") {
        const session = repository.lastSession(id);
        if (!processManager.isManaged(id) || !session || session.stoppedAt) {
          await interaction.reply({
            content: `Atividade não confirmada. Estado: ${server.state}.`,
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(session.startedAt)) / 1000));
        await interaction.reply({
          content: `Ativo há ${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (interaction.commandName === "start") {
        if (!canStart(interaction)) {
          repository.audit("discord.denied.start", id, interaction.user.id);
          recordPermissionDenial(repository, notificationService, "start", id, interaction.user.id);
          await interaction.reply({
            content: "Você não tem autorização para iniciar servidores.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        const profileId = interaction.options.getString("mundo") ?? undefined;
        if (!profileId && server.profiles.length > 1) {
          await interaction.reply({
            content: `Escolha o mundo que será iniciado em **${server.name}**.`,
            components: profileSelection(server, "start"),
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
          await startFromDiscord(
            repository,
            processManager,
            backupService,
            startNotifications,
            notificationService,
            server,
            profileId,
            interaction.user.id,
            async (content) => {
              await interaction.editReply({ content, allowedMentions: { parse: [] } });
            },
          );
        } catch (error) {
          await interaction.editReply(error instanceof Error ? error.message : "Falha ao iniciar o servidor.");
        }
        return;
      }
      if (interaction.commandName === "stop" || interaction.commandName === "restart") {
        if (!canManage(interaction)) {
          repository.audit(`discord.denied.${interaction.commandName}`, id, interaction.user.id);
          recordPermissionDenial(repository, notificationService, interaction.commandName, id, interaction.user.id);
          await interaction.reply({
            content: "Você não tem autorização para encerrar servidores.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        const operationId = notificationService?.begin(server, interaction.commandName, "discord", interaction.user.id);
        const activeProfileId = repository.getManagedProcess(server.id)?.profileId;
        const restartReminders =
          interaction.commandName === "restart"
            ? (notificationService?.remind(server, activeProfileId, "antes da inicialização") ?? [])
            : [];
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
          if (interaction.commandName === "restart") await processManager.restart(server, interaction.user.id);
          else await processManager.stop(server, interaction.user.id);
          const finalState = repository.get(server.id)?.state;
          const confirmed = interaction.commandName === "stop" ? finalState === "OFFLINE" : finalState === "ONLINE";
          const stopReminders =
            interaction.commandName === "stop" && confirmed
              ? (notificationService?.remind(server, activeProfileId, "após desligar") ?? [])
              : [];
          if (operationId)
            notificationService?.finish(
              operationId,
              confirmed ? "success" : "unconfirmed",
              confirmed
                ? `Operação confirmada: ${finalState}.`
                : `Estado ${finalState ?? "desconhecido"}; operação não confirmada.`,
            );
          const reminderMessages = interaction.commandName === "restart" ? restartReminders : stopReminders;
          const reminderText = reminderMessages.length
            ? `\n\nLembretes pendentes:\n${reminderMessages.map((item) => `• ${item}`).join("\n")}`
            : "";
          await interaction.editReply(
            (interaction.commandName === "restart" ? "Reinicialização concluída." : "Encerramento seguro confirmado.") +
              reminderText,
          );
        } catch (error) {
          if (operationId)
            notificationService?.finish(
              operationId,
              "failed",
              error instanceof Error ? error.message : "Falha na operação do servidor.",
            );
          await interaction.editReply(error instanceof Error ? error.message : "Falha ao encerrar o servidor.");
        }
        return;
      }
    } catch (error) {
      logger.error({ err: error }, "Falha ao processar interação Discord");
      if (interaction.deferred || interaction.replied)
        await interaction.editReply("Ocorreu um erro ao processar a solicitação.");
      else
        await interaction.reply({
          content: "Ocorreu um erro ao processar a solicitação.",
          flags: MessageFlags.Ephemeral,
        });
    }
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.inGuild() || interaction.guildId !== config.guildId) return;
    notificationService?.rememberDiscordActor(
      interaction.user.id,
      interaction.user.globalName ?? interaction.user.username,
      interaction.user.username,
    );
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("sd:profile:")) {
      const [, , action, id, token] = interaction.customId.split(":");
      let serverId = id;
      let displayName: string | null = null;
      if (action === "backup" && token) {
        const pending = pendingBackupProfiles.get(token);
        if (!pending || pending.expiresAt <= Date.now()) {
          pendingBackupProfiles.delete(token);
          await interaction.reply({
            content: "Esta seleção expirou. Execute /backup novamente.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        if (pending.userId !== interaction.user.id) {
          await interaction.reply({
            content: "Somente quem solicitou o backup pode escolher o mundo nesta seleção.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        serverId = pending.serverId;
        displayName = pending.displayName;
        pendingBackupProfiles.delete(token);
      }
      const server = serverId ? repository.get(serverId) : undefined;
      const profileId = interaction.values[0];
      if (!server || !profileId || !server.profiles.some((profile) => profile.id === profileId)) {
        await interaction.reply({ content: "Servidor ou mundo não encontrado.", flags: MessageFlags.Ephemeral });
        return;
      }
      if (action === "start" && !canStart(interaction)) {
        repository.audit("discord.denied.start", server.id, interaction.user.id);
        recordPermissionDenial(repository, notificationService, "start", server.id, interaction.user.id);
        await interaction.reply({
          content: "Você não tem autorização para iniciar servidores.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (action === "backup" && !canManage(interaction)) {
        repository.audit("discord.denied.backup", server.id, interaction.user.id);
        recordPermissionDenial(repository, notificationService, "backup", server.id, interaction.user.id);
        await interaction.reply({
          content: "Somente gerentes e administradores podem criar backups.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (action !== "start" && action !== "backup") return;
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const profile = server.profiles.find((item) => item.id === profileId)!;
        if (action === "start") {
          await startFromDiscord(
            repository,
            processManager,
            backupService,
            startNotifications,
            notificationService,
            server,
            profile.id,
            interaction.user.id,
            async (content) => {
              await interaction.editReply({ content, allowedMentions: { parse: [] } });
            },
          );
        } else {
          let lastProgressUpdate = 0;
          let progressUpdates = Promise.resolve();
          const result = await processManager.withOfflineServerLock(server.id, () =>
            backupService.create(
              server.id,
              profile.id,
              interaction.user.id,
              (progress) => {
                if (Date.now() - lastProgressUpdate < 1200 && progress.percent < 100) return;
                lastProgressUpdate = Date.now();
                progressUpdates = progressUpdates
                  .then(() => interaction.editReply(formatBackupProgress(progress)))
                  .then(() => undefined)
                  .catch(() => undefined);
              },
              displayName,
            ),
          );
          await progressUpdates;
          await interaction.editReply(formatBackupResult(profile.name, result));
        }
      } catch (error) {
        const reason = "⏳ Já existe um backup ou restauração em andamento para este servidor.";
        if (
          !(await followActiveProgress(
            backupService,
            server.id,
            (content) => interaction.editReply({ content, allowedMentions: { parse: [] } }),
            reason,
          ))
        )
          await interaction.editReply(
            error instanceof Error ? error.message : "Não foi possível concluir a solicitação.",
          );
      }
      return;
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("sd:restore:")) {
      const [, , serverId] = interaction.customId.split(":");
      const server = serverId ? repository.get(serverId) : undefined;
      const backupId = interaction.values[0];
      const backup = backupId ? repository.getBackup(backupId) : undefined;
      if (!server || !backup || backup.serverId !== server.id) {
        await interaction.reply({ content: "Servidor ou backup não encontrado.", flags: MessageFlags.Ephemeral });
        return;
      }
      if (!canManage(interaction)) {
        repository.audit("discord.denied.restore", server.id, interaction.user.id);
        recordPermissionDenial(repository, notificationService, "restore", server.id, interaction.user.id);
        await interaction.reply({
          content: "Somente gerentes e administradores podem restaurar backups.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.update({
        content: `Restaurar **${backup.displayName || server.profiles.find((profile) => profile.id === backup.profileId)?.name || "backup"}** em **${server.name}**? Escolha se deseja criar uma cópia de segurança do save atual.`,
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(`sd:rc:y:${server.id}:${backup.id}`)
              .setLabel("Restaurar com cópia")
              .setStyle(ButtonStyle.Primary),
            new ButtonBuilder()
              .setCustomId(`sd:rc:n:${server.id}:${backup.id}`)
              .setLabel("Restaurar sem cópia")
              .setStyle(ButtonStyle.Danger),
          ),
        ],
      });
      return;
    }
    if (interaction.isButton() && interaction.customId.startsWith("sd:rc:")) {
      const [, , choice, serverId, backupId] = interaction.customId.split(":");
      const server = serverId ? repository.get(serverId) : undefined;
      const backup = backupId ? repository.getBackup(backupId) : undefined;
      if (!server || !backup || backup.serverId !== server.id || !["y", "n"].includes(choice ?? "")) {
        await interaction.reply({ content: "Servidor ou backup não encontrado.", flags: MessageFlags.Ephemeral });
        return;
      }
      if (!canManage(interaction)) {
        repository.audit("discord.denied.restore", server.id, interaction.user.id);
        recordPermissionDenial(repository, notificationService, "restore", server.id, interaction.user.id);
        await interaction.reply({
          content: "Somente gerentes e administradores podem restaurar backups.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const createSafetyBackup = choice === "y";
      await interaction.deferUpdate();
      try {
        let lastProgressUpdate = 0;
        let progressUpdates = Promise.resolve();
        const result = await processManager.withOfflineServerLock(server.id, () =>
          backupService.restore(
            server.id,
            backup.id,
            interaction.user.id,
            (progress) => {
              if (Date.now() - lastProgressUpdate < 1200 && progress.percent < 100) return;
              lastProgressUpdate = Date.now();
              progressUpdates = progressUpdates
                .then(() => interaction.editReply(formatBackupProgress(progress)))
                .then(() => undefined)
                .catch(() => undefined);
            },
            createSafetyBackup,
          ),
        );
        await progressUpdates;
        await interaction.editReply(formatRestoreResult(result, createSafetyBackup));
      } catch (error) {
        const reason = "⏳ Já existe um backup ou restauração em andamento para este servidor.";
        if (
          !(await followActiveProgress(
            backupService,
            server.id,
            (content) => interaction.editReply({ content, allowedMentions: { parse: [] } }),
            reason,
          ))
        )
          await interaction.editReply(error instanceof Error ? error.message : "Falha ao restaurar o backup.");
      }
      return;
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "sd:server") {
      const id = interaction.values[0];
      const server = id ? repository.get(id) : undefined;
      if (!server) {
        await interaction.reply({ content: "Servidor não encontrado.", flags: MessageFlags.Ephemeral });
        return;
      }
      const embed = new EmbedBuilder()
        .setTitle(server.name)
        .setDescription(
          `${server.game} · ${server.state}${repository.getManagedProcess(server.id) ? ` · Mundo ativo: ${server.profiles.find((profile) => profile.id === repository.getManagedProcess(server.id)?.profileId)?.name ?? "desconhecido"}` : ""}`,
        )
        .addFields(
          {
            name: "Conexão",
            value: server.gamePort
              ? `${server.publicHost ?? server.host}:${server.gamePort}/${server.gameProtocol.toUpperCase()}`
              : "Não configurada",
            inline: true,
          },
          {
            name: "Jogadores",
            value: processManager.supportsPlayerList(server)
              ? "Use o botão Jogadores abaixo ou /players para consultar nomes."
              : "Consulta de nomes não suportada por este adaptador.",
            inline: true,
          },
        );
      const actions = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`sd:action:start:${server.id}`)
          .setLabel("Iniciar")
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`sd:action:stop:${server.id}`)
          .setLabel("Desligar")
          .setStyle(ButtonStyle.Danger)
          .setDisabled(!processManager.supportsShutdown(server) || !processManager.isManaged(server.id)),
        new ButtonBuilder()
          .setCustomId(`sd:action:restart:${server.id}`)
          .setLabel("Reiniciar")
          .setStyle(ButtonStyle.Primary)
          .setDisabled(!processManager.supportsShutdown(server) || !processManager.isManaged(server.id)),
        new ButtonBuilder()
          .setCustomId(`sd:action:players:${server.id}`)
          .setLabel("Jogadores")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(!processManager.supportsPlayerList(server)),
      );
      await interaction.reply({ embeds: [embed], components: [actions], flags: MessageFlags.Ephemeral });
      return;
    }
    if (interaction.isButton() && interaction.customId === "sd:refresh") {
      await updatePanel(client, repository, processManager);
      await interaction.reply({ content: "Painel atualizado.", flags: MessageFlags.Ephemeral });
      return;
    }
    if (interaction.isButton() && interaction.customId === "sd:players") {
      const operationId = notificationService?.beginHost(
        "Consultar jogadores",
        "discord",
        interaction.user.id,
        "Servidores online",
      );
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const onlineServers = repository.list().filter((server) => server.state === "ONLINE");
      const reports = await Promise.all(
        onlineServers.map(async (server) => {
          const supported = processManager.supportsPlayerList(server);
          try {
            const players = supported ? await processManager.getPlayers(server) : null;
            return { players, supported, text: `**${server.name}**\n${formatPlayerList(players, supported)}` };
          } catch {
            return {
              players: null,
              supported: false,
              text: `**${server.name}**\nN\u00e3o foi poss\u00edvel consultar jogadores.`,
            };
          }
        }),
      );
      const allConfirmed = reports.every((report) => report.supported && report.players !== null);
      if (operationId)
        notificationService?.finish(
          operationId,
          reports.length === 0 ? "info" : allConfirmed ? "success" : "warning",
          reports.length
            ? `Consulta conclu\u00edda em ${reports.length} servidor(es); ${reports.reduce((total, report) => total + (report.players?.length ?? 0), 0)} jogador(es) informado(s).`
            : "N\u00e3o havia servidores online para consultar.",
        );
      const content = reports.length
        ? reports.map((report) => report.text).join("\n\n")
        : "Nenhum servidor est\u00e1 online.";
      await interaction.editReply({ content: content.slice(0, 1900), allowedMentions: { parse: [] } });
      return;
    }
    if (interaction.isButton() && interaction.customId === "sd:host") {
      const [host, resources] = await Promise.all([getHostSnapshot(), processManager.getResourceSnapshot()]);
      await interaction.reply({
        content: [
          `**Host NexHost** · CPU ${host.cpuPercent.toFixed(0)}% · uptime ${Math.floor(host.uptimeSeconds / 3600)} h`,
          `RAM livre: ${host.freeMemoryMb.toLocaleString("pt-BR")} / ${host.totalMemoryMb.toLocaleString("pt-BR")} MB`,
          `Reservada: ${resources.reservedForStartupMb.toLocaleString("pt-BR")} MB · margem para iniciar: ${resources.availableForNewStartMb.toLocaleString("pt-BR")} MB · mínimo livre: ${resources.minimumFreeMemoryMb.toLocaleString("pt-BR")} MB`,
          `Disco livre: ${host.freeDiskMb.toLocaleString("pt-BR")} MB`,
        ].join("\n"),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (!interaction.isButton() || !interaction.customId.startsWith("sd:action:")) return;
    const [, , action, id] = interaction.customId.split(":");
    const server = id ? repository.get(id) : undefined;
    if (!server) {
      await interaction.reply({ content: "Servidor não encontrado.", flags: MessageFlags.Ephemeral });
      return;
    }
    if (action === "players") {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const { players, supported } = await queryPlayersWithNotification(
        processManager,
        notificationService,
        server,
        interaction.user.id,
      );
      await interaction.editReply({
        content: formatPlayerList(players, supported),
        allowedMentions: { parse: [] },
      });
      return;
    }
    if (action === "start") {
      if (!canStart(interaction)) {
        repository.audit("discord.denied.start", id ?? null, interaction.user.id);
        recordPermissionDenial(repository, notificationService, "start", id ?? null, interaction.user.id);
        await interaction.reply({
          content: "Você não tem autorização para iniciar servidores.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (server.profiles.length > 1) {
        await interaction.reply({
          content: `Escolha o mundo que será iniciado em **${server.name}**.`,
          components: profileSelection(server, "start"),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        await startFromDiscord(
          repository,
          processManager,
          backupService,
          startNotifications,
          notificationService,
          server,
          undefined,
          interaction.user.id,
          async (content) => {
            await interaction.editReply({ content, allowedMentions: { parse: [] } });
          },
        );
      } catch (error) {
        await interaction.editReply(error instanceof Error ? error.message : "Falha ao iniciar o servidor.");
      }
      return;
    }
    if (action === "stop" || action === "restart") {
      if (!canManage(interaction)) {
        repository.audit(`discord.denied.${action}`, id ?? null, interaction.user.id);
        recordPermissionDenial(repository, notificationService, action, id ?? null, interaction.user.id);
        await interaction.reply({
          content: "Você não tem autorização para encerrar servidores.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const operationId = notificationService?.begin(server, action, "discord", interaction.user.id);
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        if (action === "restart") await processManager.restart(server, interaction.user.id);
        else await processManager.stop(server, interaction.user.id);
        const finalState = repository.get(server.id)?.state;
        const confirmed = action === "stop" ? finalState === "OFFLINE" : finalState === "ONLINE";
        if (operationId)
          notificationService?.finish(
            operationId,
            confirmed ? "success" : "unconfirmed",
            confirmed
              ? `Operação confirmada: ${finalState}.`
              : `Estado ${finalState ?? "desconhecido"}; operação não confirmada.`,
          );
        await interaction.editReply(
          action === "restart" ? "Reinicialização concluída." : "Encerramento seguro confirmado.",
        );
      } catch (error) {
        if (operationId)
          notificationService?.finish(
            operationId,
            "failed",
            error instanceof Error ? error.message : "Falha na operação do servidor.",
          );
        await interaction.editReply(error instanceof Error ? error.message : "Falha ao encerrar o servidor.");
      }
    }
  });

  return client;
}

function formatPlayerList(players: string[] | null, supported: boolean): string {
  if (!supported) return "Este servidor não oferece consulta de nomes de jogadores.";
  if (players === null) return "Não foi possível consultar os jogadores. A falha não significa zero jogadores.";
  if (players.length === 0) return "0 jogadores conectados.";

  const heading = `Jogadores conectados (${players.length}):`;
  const lines: string[] = [];
  let used = heading.length + 1;
  for (const name of players) {
    const line = `• ${name.replace(/[\r\n]/g, " ").trim()}`;
    if (used + line.length + 1 > 1800) break;
    lines.push(line);
    used += line.length + 1;
  }
  if (lines.length < players.length) {
    lines.push(`… e mais ${players.length - lines.length} jogador(es) não exibidos pelo limite do Discord.`);
  }
  return [heading, ...lines].join("\n");
}

async function updatePanel(
  client: Client,
  repository: ServerRepository,
  processManager: ProcessManager,
): Promise<void> {
  if (config.channel !== "stable" || !config.statusChannelId || !config.guildId) return;
  try {
    const channel = await client.channels.fetch(config.statusChannelId);
    if (!channel || (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement)) {
      logger.warn({ channelId: config.statusChannelId }, "Canal do painel ausente ou não é um canal de texto");
      return;
    }
    const textChannel = channel as TextChannel | NewsChannel;
    const servers = repository.list().slice(0, 24);
    const [host, resources] = await Promise.all([getHostSnapshot(), processManager.getResourceSnapshot()]);
    const playerCounts = new Map<string, number | null>();
    await Promise.all(
      servers
        .filter((server) => server.state === "ONLINE")
        .map(async (server) => {
          if (!processManager.supportsPlayerList(server)) {
            playerCounts.set(server.id, null);
            return;
          }
          const players = await processManager.getPlayers(server);
          playerCounts.set(server.id, players === null ? null : players.length);
        }),
    );
    const embed = createServerDashboardEmbed({ servers, host, resources, playerCounts });
    const components = [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("sd:server")
          .setPlaceholder("Selecione um servidor para gerenciar")
          .setMinValues(1)
          .setMaxValues(1)
          .addOptions(
            servers.length
              ? servers.map((server) => ({
                  label: server.name.slice(0, 100),
                  description: `${server.game} · ${server.state}`.slice(0, 100),
                  value: server.id,
                }))
              : [{ label: "Nenhum servidor cadastrado", value: "none" }],
          )
          .setDisabled(servers.length === 0),
      ),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("sd:refresh").setLabel("↻ Atualizar").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("sd:players").setLabel("♧ Jogadores").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("sd:host").setLabel("▣ Host").setStyle(ButtonStyle.Secondary),
      ),
    ];
    const payload = { embeds: [embed], components };
    const fingerprint = JSON.stringify({
      embed: embed.toJSON(),
      components: components.map((component) => component.toJSON()),
    });
    const panel = repository.getPanel();
    let message = panel?.messageId ? await textChannel.messages.fetch(panel.messageId).catch(() => null) : null;
    if (!message) {
      message = await textChannel.send(payload);
      repository.setPanel(config.guildId, config.statusChannelId, message.id);
      lastPanelFingerprint = fingerprint;
      return;
    }
    if (lastPanelFingerprint === fingerprint) return;
    await message.edit(payload);
    lastPanelFingerprint = fingerprint;
  } catch (error) {
    logger.warn({ err: error }, "Falha ao atualizar o painel Discord");
  }
}
