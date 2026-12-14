import { ApplicationCommandPermissionType, REST, Routes } from "discord.js";
import { config } from "../config.js";
import { commands } from "./commands.js";
import { logger } from "../logging/logger.js";

export async function registerCommands(): Promise<void> {
  const applicationId = config.applicationId;
  if (!config.discordToken || !config.guildId || !applicationId) {
    throw new Error("Defina DISCORD_TOKEN, DISCORD_GUILD_ID e DISCORD_APPLICATION_ID no .env.");
  }
  const rest = new REST({ version: "10" }).setToken(config.discordToken);
  const registered = (await rest.put(Routes.applicationGuildCommands(applicationId, config.guildId), {
    body: commands,
  })) as { id: string; name: string }[];

  const adminRoles = config.adminRoleIds;
  const managerRoles = config.channel === "development" ? [] : config.managerRoleIds;
  const viewerRoles = config.channel === "development" ? [] : config.viewerRoleIds;
  const adminUsers = config.channel === "development" ? [] : config.adminUserIds;
  for (const command of registered) {
    const roleIds = [
      ...adminRoles,
      ...(command.name === "admin" ? [] : managerRoles),
      ...(["servers", "status", "connect", "players", "uptime"].includes(command.name) ? viewerRoles : []),
    ];
    const permissions = [
      ...roleIds.map((id) => ({ id, type: ApplicationCommandPermissionType.Role, permission: true })),
      ...(command.name === "admin"
        ? adminUsers.map((id) => ({ id, type: ApplicationCommandPermissionType.User, permission: true }))
        : []),
    ];
    if (permissions.length === 0) continue;
    try {
      await rest.put(Routes.applicationCommandPermissions(applicationId, config.guildId, command.id), {
        body: { permissions },
      });
    } catch (error) {
      logger.warn(
        { command: command.name, reason: error instanceof Error ? error.name : "Discord API error" },
        "Discord registrou o comando, mas não permitiu atualizar sua visibilidade por cargo; as permissões são verificadas pelo NexHost",
      );
    }
  }
}
