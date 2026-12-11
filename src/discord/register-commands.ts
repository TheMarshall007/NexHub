import { REST, Routes } from "discord.js";
import { config } from "../config.js";
import { commands } from "./commands.js";

export async function registerCommands(): Promise<void> {
  const applicationId = process.env["DISCORD_APPLICATION_ID"];
  if (!config.discordToken || !config.guildId || !applicationId) {
    throw new Error("Defina DISCORD_TOKEN, DISCORD_GUILD_ID e DISCORD_APPLICATION_ID no .env.");
  }
  const rest = new REST({ version: "10" }).setToken(config.discordToken);
  await rest.put(Routes.applicationGuildCommands(applicationId, config.guildId), {
    body: commands,
  });
}
