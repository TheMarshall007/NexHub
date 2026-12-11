import dgram from "node:dgram";
import net from "node:net";

export type PortProtocol = "tcp" | "udp";

export interface LocalPortProbe {
  available: boolean;
  reason?: string;
}

function codeOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as NodeJS.ErrnoException).code)
    : undefined;
}

/** Tests whether ServerDock can exclusively bind the local IPv4 endpoint. Occupancy is never readiness. */
export async function probeLocalPort(protocol: PortProtocol, port: number): Promise<LocalPortProbe> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { available: false, reason: "A porta configurada está fora do intervalo válido." };
  }

  if (protocol === "tcp") {
    return new Promise((resolve) => {
      const server = net.createServer();
      let settled = false;
      const finish = (result: LocalPortProbe) => {
        if (settled) return;
        settled = true;
        if (server.listening) server.close(() => resolve(result));
        else resolve(result);
      };
      server.once("error", (error) => {
        const code = codeOf(error);
        finish(
          code === "EADDRINUSE"
            ? { available: false, reason: `A porta TCP ${port} já está ocupada.` }
            : { available: false, reason: `Não foi possível verificar a porta TCP ${port} (${code ?? "erro"}).` },
        );
      });
      server.listen({ host: "127.0.0.1", port, exclusive: true }, () => finish({ available: true }));
    });
  }

  return new Promise((resolve) => {
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: false });
    let settled = false;
    let bound = false;
    const finish = (result: LocalPortProbe) => {
      if (settled) return;
      settled = true;
      if (bound) socket.close(() => resolve(result));
      else resolve(result);
    };
    socket.once("error", (error) => {
      const code = codeOf(error);
      finish(
        code === "EADDRINUSE"
          ? {
              available: false,
              reason: `A porta UDP ${port} já está ocupada; isso indica conflito, não que o jogo esteja pronto.`,
            }
          : { available: false, reason: `Não foi possível verificar a porta UDP ${port} (${code ?? "erro"}).` },
      );
    });
    socket.bind({ address: "127.0.0.1", port, exclusive: true }, () => {
      bound = true;
      finish({ available: true });
    });
  });
}

/** Compatibility helper retained for older tests and callers. */
export async function isLoopbackPortOpen(port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (open: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}
