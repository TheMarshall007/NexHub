import type { ServerState } from "./server.js";

const allowedTransitions: Record<ServerState, readonly ServerState[]> = {
  OFFLINE: ["STARTING", "MAINTENANCE", "UNKNOWN"],
  STARTING: ["OFFLINE", "RUNNING", "ONLINE", "ERROR", "STOPPING", "UNKNOWN"],
  RUNNING: ["OFFLINE", "ONLINE", "STOPPING", "RESTARTING", "ERROR", "UNKNOWN"],
  ONLINE: ["OFFLINE", "STOPPING", "RESTARTING", "ERROR", "UNKNOWN"],
  STOPPING: ["OFFLINE", "RUNNING", "ERROR", "UNKNOWN"],
  RESTARTING: ["STARTING", "ERROR", "UNKNOWN"],
  ERROR: ["OFFLINE", "STARTING", "MAINTENANCE", "UNKNOWN"],
  MAINTENANCE: ["OFFLINE", "STARTING", "UNKNOWN"],
  UNKNOWN: ["OFFLINE", "STARTING", "RUNNING", "ONLINE", "STOPPING", "ERROR", "MAINTENANCE"],
};

export function canTransition(from: ServerState, to: ServerState): boolean {
  return from === to || allowedTransitions[from].includes(to);
}

export function assertTransition(from: ServerState, to: ServerState): void {
  if (!canTransition(from, to)) {
    throw new Error(`Transição de estado inválida: ${from} -> ${to}`);
  }
}
