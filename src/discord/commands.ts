import { SlashCommandBuilder, type SlashCommandStringOption } from "discord.js";

const serverOption = (option: SlashCommandStringOption) =>
  option.setName("servidor").setDescription("Servidor cadastrado.").setRequired(true).setAutocomplete(true);

export const commands = [
  new SlashCommandBuilder().setName("servers").setDescription("Lista os servidores cadastrados e seu estado atual."),
  new SlashCommandBuilder()
    .setName("status")
    .setDescription("Consulta o estado de um servidor.")
    .addStringOption(serverOption),
  new SlashCommandBuilder()
    .setName("players")
    .setDescription("Consulta os jogadores conectados.")
    .addStringOption(serverOption),
  new SlashCommandBuilder()
    .setName("connect")
    .setDescription("Mostra informações de conexão.")
    .addStringOption(serverOption),
  new SlashCommandBuilder()
    .setName("uptime")
    .setDescription("Consulta o tempo de atividade confirmado.")
    .addStringOption(serverOption),
  new SlashCommandBuilder().setName("host").setDescription("Consulta o uso de recursos do computador host."),
  new SlashCommandBuilder()
    .setName("start")
    .setDescription("Inicia um servidor autorizado.")
    .addStringOption(serverOption),
  new SlashCommandBuilder()
    .setName("stop")
    .setDescription("Solicita encerramento seguro.")
    .addStringOption(serverOption),
  new SlashCommandBuilder()
    .setName("restart")
    .setDescription("Solicita reinicialização segura.")
    .addStringOption(serverOption),
  new SlashCommandBuilder()
    .setName("admin")
    .setDescription("Comandos administrativos do ServerDock.")
    .addSubcommand((subcommand) => subcommand.setName("painel").setDescription("Atualiza o painel de status."))
    .addSubcommand((subcommand) => subcommand.setName("servidores").setDescription("Lista cadastros e estados.")),
].map((command) => command.toJSON());
