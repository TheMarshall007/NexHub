export interface TimedProgress {
  startedAt: string;
  percent: number;
}

export interface ProgressTiming {
  elapsedSeconds: number;
  estimatedRemainingSeconds?: number;
}

/** ETA is intentionally hidden until elapsed time and progress provide a useful estimate. */
export function getProgressTiming(progress: TimedProgress, now = Date.now()): ProgressTiming {
  const startedAt = Date.parse(progress.startedAt);
  const elapsedSeconds = Number.isFinite(startedAt) ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0;
  if (elapsedSeconds < 30 || progress.percent < 5 || progress.percent >= 100) return { elapsedSeconds };
  const estimatedRemainingSeconds = Math.max(0, Math.round((elapsedSeconds * (100 - progress.percent)) / progress.percent));
  return { elapsedSeconds, estimatedRemainingSeconds };
}

export function formatDuration(seconds: number): string {
  const totalMinutes = Math.max(0, Math.ceil(seconds / 60));
  if (totalMinutes < 1) return "menos de 1 min";
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes} min`;
  return minutes ? `${hours} h ${minutes} min` : `${hours} h`;
}
