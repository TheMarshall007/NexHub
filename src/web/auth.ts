import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

interface AuthRecord {
  version: 1;
  salt: string;
  hash: string;
}

function hashToken(token: string, salt: Buffer): Buffer {
  return scryptSync(token, salt, 64, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

export async function initializeWebToken(dataDir: string, reset = false): Promise<string | undefined> {
  await mkdir(dataDir, { recursive: true });
  const filename = path.join(dataDir, "web-admin-auth.json");
  if (reset) await rm(path.join(dataDir, "web-session.key"), { force: true });
  if (!reset) {
    try {
      const current = JSON.parse(await readFile(filename, "utf8")) as AuthRecord;
      if (current.version === 1 && /^[a-f0-9]{32}$/.test(current.salt) && /^[a-f0-9]{128}$/.test(current.hash))
        return undefined;
      throw new Error("Admin token store is invalid; do not delete it automatically.");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        /* first run */
      } else throw error;
    }
  }
  const token = randomBytes(32).toString("base64url");
  const salt = randomBytes(16);
  const record: AuthRecord = { version: 1, salt: salt.toString("hex"), hash: hashToken(token, salt).toString("hex") };
  const temporary = `${filename}.${randomBytes(6).toString("hex")}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(record), "utf8");
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, filename);
  } finally {
    await rm(temporary, { force: true });
  }
  return token;
}

export async function loadWebAuth(dataDir: string): Promise<{ sessionKey: Buffer; verify(token: string): boolean }> {
  const authPath = path.join(dataDir, "web-admin-auth.json");
  const auth = JSON.parse(await readFile(authPath, "utf8")) as AuthRecord;
  if (auth.version !== 1 || !/^[a-f0-9]{32}$/.test(auth.salt) || !/^[a-f0-9]{128}$/.test(auth.hash)) {
    throw new Error("Invalid local web authentication record.");
  }
  const salt = Buffer.from(auth.salt, "hex");
  const expected = Buffer.from(auth.hash, "hex");
  // Sessions are deliberately ephemeral: restarting ServerDock invalidates every browser cookie.
  const sessionKey = randomBytes(32);
  return {
    sessionKey,
    verify(token: string) {
      if (token.length < 32 || token.length > 256) return false;
      const candidate = hashToken(token, salt);
      return timingSafeEqual(candidate, expected);
    },
  };
}
