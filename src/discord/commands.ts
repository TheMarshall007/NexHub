import { SlashCommandBuilder, type SlashCommandStringOption } from "discord.js";

const serverOption = (option: SlashCommandStringOption) =>
  option.setName("servidor").setDescription("Servidor cadastrado.").setRequired(true).setAutocomplete(true);
const backupOption = (option: SlashCommandStringOption) =>
  option.setName("backup").setDescription("Backup para gerenciar.").setRequired(true).setAutocomplete(true);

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
    .addStringOption(serverOption)
    .addStringOption((option) =>
      option.setName("mundo").setDescription("Mundo/save a iniciar.").setRequired(false).setAutocomplete(true),
    ),
  new SlashCommandBuilder()
    .setName("backup")
    .setDescription("Cria um backup local de um mundo offline.")
    .addStringOption(serverOption)
    .addStringOption((option) =>
      option.setName("mundo").setDescription("Mundo/save para copiar.").setRequired(false).setAutocomplete(true),
    )
    .addStringOption((option) =>
      option
        .setName("nome")
        .setDescription("Nome opcional para identificar o backup.")
        .setMaxLength(80)
        .setRequired(false),
    ),
  new SlashCommandBuilder()
    .setName("backup-rename")
    .setDescription("Renomeia um backup existente.")
    .addStringOption(serverOption)
    .addStringOption(backupOption)
    .addStringOption((option) =>
      option
        .setName("nome")
        .setDescription("Novo nome; deixe vazio para voltar ao nome automático.")
        .setMaxLength(80)
        .setRequired(false),
    ),
  new SlashCommandBuilder()
    .setName("backup-pin")
    .setDescription("Fixa ou libera um backup da retenção automática.")
    .addStringOption(serverOption)
    .addStringOption(backupOption)
    .addBooleanOption((option) => option.setName("fixado").setDescription("Manter protegido da retenção e exclusão manual.").setRequired(true)),
  new SlashCommandBuilder()
    .setName("backups")
    .setDescription("Lista os backups disponíveis de um servidor.")
    .addStringOption(serverOption)
    .addStringOption((option) =>
      option.setName("mundo").setDescription("Filtra pelo mundo/save.").setRequired(false).setAutocomplete(true),
    ),
  new SlashCommandBuilder()
    .setName("restore")
    .setDescription("Restaura um backup de um mundo offline.")
    .addStringOption(serverOption)
    .addStringOption((option) =>
      option
        .setName("mundo")
        .setDescription("Filtra os backups pelo mundo/save.")
        .setRequired(false)
        .setAutocomplete(true),
    ),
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
    .setDescription("Comandos administrativos do NexHost.")
    .addSubcommand((subcommand) => subcommand.setName("painel").setDescription("Atualiza o painel de status."))
    .addSubcommand((subcommand) => subcommand.setName("servidores").setDescription("Lista cadastros e estados.")),
].map((command) => command.toJSON());
