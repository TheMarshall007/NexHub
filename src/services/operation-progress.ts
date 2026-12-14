import type { BackupProgress, BackupService } from "./backup-service.js";
import { formatDuration, getProgressTiming } from "../domain/progress-timing.js";

export type ActiveProgressSource = Pick<BackupService, "getProgress" | "subscribe">;

export function formatBackupProgress(progress: BackupProgress, now = Date.now()): string {
  const action = progress.action === "backup" ? "Backup" : "Restauração";
  const timing = getProgressTiming(progress, now);
  const rawMessage = progress.message ?? progress.stage;
  const message = progress.state === "failed" && /[A-Za-z]:[\\/]|\\\\|(?:^|\s)\/(?:[^/\s]+\/)+/.test(rawMessage)
    ? "Falha técnica durante a operação; consulte os logs locais do NexHost."
    : rawMessage.slice(0, 250);
  const files = progress.totalFiles
    ? ` · ${progress.filesCompleted.toLocaleString("pt-BR")}/${progress.totalFiles.toLocaleString("pt-BR")} arquivos`
    : "";
  const eta = timing.estimatedRemainingSeconds === undefined
    ? ""
    : ` · estimativa de ${formatDuration(timing.estimatedRemainingSeconds)} restantes`;
  return `**${action} · ${progress.profileName}**\n${message}\n${progress.percent}%${files}\nDecorrido ${formatDuration(timing.elapsedSeconds)}${eta}`;
}

export async function followActiveProgress(
  source: ActiveProgressSource,
  serverId: string,
  editReply: (content: string) => Promise<unknown>,
  reason: string,
  known?: BackupProgress,
  options: { pollIntervalMs?: number; timeoutMs?: number } = {},
): Promise<boolean> {
  const initial = known ?? source.getProgress(serverId);
  if (!initial) return false;
  let latest: BackupProgress = initial;
  let lastSentAt = "";
  let finished = false;
  let flushInFlight = false;
  let resolveDone: (() => void) | undefined;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: () => void = () => {};
  const stop = () => {
    if (finished) return;
    finished = true;
    unsubscribe();
    if (ticker) clearInterval(ticker);
    if (expiry) clearTimeout(expiry);
    resolveDone?.();
  };
  const flush = async () => {
    if (finished || flushInFlight || latest.updatedAt === lastSentAt) return;
    flushInFlight = true;
    const snapshot = latest;
    const suffix = snapshot.state === "running"
      ? "Este pedido não iniciou outra operação. Tente novamente quando ela terminar."
      : "A operação terminou; este pedido não foi enfileirado. Tente novamente se ainda quiser iniciar a ação.";
    try {
      await editReply(`${reason}\n${formatBackupProgress(snapshot)}\n${suffix}`.slice(0, 1900));
      lastSentAt = snapshot.updatedAt;
      if (snapshot.state !== "running") stop();
    } catch {
      // An expired Discord token leaves the last successfully sent progress visible.
      stop();
    } finally {
      flushInFlight = false;
      if (!finished && latest.updatedAt !== lastSentAt && latest.updatedAt !== snapshot.updatedAt) void flush();
    }
  };
  unsubscribe = source.subscribe((progress) => {
    if (progress.serverId === serverId) latest = progress;
  });
  const current = source.getProgress(serverId);
  if (current && current.updatedAt !== latest.updatedAt) latest = current;
  await flush();
  if (finished) return true;
  await new Promise<void>((resolve) => {
    resolveDone = resolve;
    ticker = setInterval(() => { void flush(); }, options.pollIntervalMs ?? 1200);
    expiry = setTimeout(stop, options.timeoutMs ?? 14 * 60 * 1000);
  });
  return true;
}
