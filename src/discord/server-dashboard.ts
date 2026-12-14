import { EmbedBuilder } from "discord.js";
import type { ServerRecord } from "../domain/server.js";
import type { HostSnapshot } from "../host/resources.js";

export interface ServerDashboardResources {
  reservedForStartupMb: number;
  minimumFreeMemoryMb: number;
  availableForNewStartMb: number;
}

export function createServerDashboardEmbed(input: {
  servers: ServerRecord[];
  host: HostSnapshot;
  resources: ServerDashboardResources;
  playerCounts: ReadonlyMap<string, number | null>;
  checkedAt?: Date;
}): EmbedBuilder {
  const online = input.servers.filter((server) => server.state === "ONLINE");
  const offline = input.servers.filter((server) => server.state === "OFFLINE");
  const transient = input.servers.length - online.length - offline.length;
  const knownPlayerCounts = online.map((server) => input.playerCounts.get(server.id));
  const playerTotal =
    online.length === 0 || knownPlayerCounts.every((count) => count !== undefined && count !== null)
      ? knownPlayerCounts.reduce<number>((total, count) => total + (count ?? 0), 0)
      : null;

  const embed = new EmbedBuilder()
    .setTitle("🖥️ Central de servidores")
    .setColor(0x5865f2)
    .setDescription(
      [
        "Gerencie seus servidores e acompanhe o host em tempo real.",
        `CPU ${input.host.cpuPercent.toFixed(0)}% · RAM livre ${input.host.freeMemoryMb.toLocaleString("pt-BR")} / ${input.host.totalMemoryMb.toLocaleString("pt-BR")} MB · disco livre ${input.host.freeDiskMb.toLocaleString("pt-BR")} MB`,
        `Reserva de inicialização ${input.resources.reservedForStartupMb.toLocaleString("pt-BR")} MB · mínimo livre ${input.resources.minimumFreeMemoryMb.toLocaleString("pt-BR")} MB · margem para novas inicializações ${input.resources.availableForNewStartMb.toLocaleString("pt-BR")} MB`,
      ].join("\n"),
    )
    .addFields(
      { name: "🟢 Online", value: String(online.length).padStart(2, "0"), inline: true },
      { name: "⚪ Offline", value: String(offline.length).padStart(2, "0"), inline: true },
      { name: "👥 Jogadores", value: playerTotal === null ? "—" : String(playerTotal).padStart(2, "0"), inline: true },
    );

  const visibleServers = input.servers.slice(0, 18);
  for (const server of visibleServers) {
    const status = statusPresentation(server.state);
    const connection = server.gamePort
      ? `${server.publicHost ?? server.host}:${server.gamePort}/${server.gameProtocol.toUpperCase()}`
      : "Conexão não configurada";
    const count = input.playerCounts.get(server.id);
    const playerLine =
      server.state !== "ONLINE"
        ? "Jogadores: —"
        : count === null || count === undefined
          ? "Jogadores: consulta indisponível"
          : `Jogadores: ${count}${server.maxPlayers ? ` / ${server.maxPlayers}` : ""}`;
    const detail =
      server.state === "OFFLINE"
        ? "Servidor disponível para iniciar"
        : server.description.trim().slice(0, 72) || `RAM estimada: ${Math.ceil(server.estimatedRamMb / 1024)} GB`;
    embed.addFields({
      name: `${status.icon} ${server.name} · ${status.label}`,
      value: `**${server.game}** · ${connection}\n${playerLine} · ${detail}`.slice(0, 1000),
      inline: false,
    });
  }

  if (input.servers.length === 0) {
    embed.addFields({ name: "Nenhum servidor cadastrado", value: "Cadastre um servidor para começar." });
  } else if (input.servers.length > visibleServers.length) {
    embed.addFields({
      name: "Mais servidores",
      value: `+${input.servers.length - visibleServers.length} servidor(es). Selecione no menu abaixo para ver as ações.`,
    });
  }

  embed.setFooter({
    text: `Host ativo há ${Math.floor(input.host.uptimeSeconds / 3600)} h${transient ? ` · ${transient} em transição` : ""} · Atualizado`,
  });
  embed.setTimestamp(input.checkedAt ?? new Date());
  return embed;
}

function statusPresentation(state: ServerRecord["state"]): { icon: string; label: string } {
  switch (state) {
    case "ONLINE":
      return { icon: "🟢", label: "Online" };
    case "OFFLINE":
      return { icon: "⚪", label: "Offline" };
    case "STARTING":
      return { icon: "🟡", label: "Iniciando" };
    case "STOPPING":
      return { icon: "🟡", label: "Desligando" };
    case "RESTARTING":
      return { icon: "🟡", label: "Reiniciando" };
    case "MAINTENANCE":
      return { icon: "🔧", label: "Manutenção" };
    case "ERROR":
      return { icon: "🔴", label: "Erro" };
    case "RUNNING":
      return { icon: "🟡", label: "Verificando" };
    case "UNKNOWN":
      return { icon: "⚫", label: "Desconhecido" };
  }
}
