import os from "node:os";
import path from "node:path";
import { statfsSync } from "node:fs";
import { config } from "../config.js";

export interface HostSnapshot {
  cpuPercent: number;
  totalMemoryMb: number;
  freeMemoryMb: number;
  freeDiskMb: number;
  uptimeSeconds: number;
}

function cpuTotals() {
  return os.cpus().reduce(
    (total, cpu) => {
      for (const value of Object.values(cpu.times)) total.total += value;
      total.idle += cpu.times.idle;
      return total;
    },
    { idle: 0, total: 0 },
  );
}

export async function sampleHost(
  previous?: ReturnType<typeof cpuTotals>,
): Promise<{ snapshot: HostSnapshot; next: ReturnType<typeof cpuTotals> }> {
  const next = cpuTotals();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const after = cpuTotals();
  const totalDelta = after.total - next.total;
  const idleDelta = after.idle - next.idle;
  const baseline = previous ?? next;
  const baselineTotalDelta = next.total - baseline.total;
  const baselineIdleDelta = next.idle - baseline.idle;
  const denominator = totalDelta > 0 ? totalDelta : baselineTotalDelta;
  const idle = totalDelta > 0 ? idleDelta : baselineIdleDelta;
  let freeDiskMb = 0;
  for (const candidate of [config.dataDir, path.dirname(config.dataDir), path.parse(config.dataDir).root]) {
    try {
      const filesystem = statfsSync(candidate);
      freeDiskMb = Math.floor((filesystem.bavail * filesystem.bsize) / 1024 / 1024);
      break;
    } catch {
      // Try a parent path before the database directory has been created.
    }
  }
  return {
    snapshot: {
      cpuPercent: denominator > 0 ? Math.max(0, Math.min(100, (1 - idle / denominator) * 100)) : 0,
      totalMemoryMb: Math.round(os.totalmem() / 1024 / 1024),
      freeMemoryMb: Math.round(os.freemem() / 1024 / 1024),
      freeDiskMb,
      uptimeSeconds: Math.floor(os.uptime()),
    },
    next: after,
  };
}

export async function getHostSnapshot(): Promise<HostSnapshot> {
  return (await sampleHost()).snapshot;
}
