import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createZipArchive, extractZipArchive } from "../src/services/backup-archive.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("ZIP archive operations", () => {
  it.skipIf(process.platform !== "win32")("creates and safely extracts a save archive on Windows", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "nexhost-zip-test-"));
    roots.push(root);
    const source = path.join(root, "source");
    const archive = path.join(root, "save.zip");
    const destination = path.join(root, "restore");
    await mkdir(path.join(source, "subfolder"), { recursive: true });
    await writeFile(path.join(source, "subfolder", "map data.bin"), Buffer.from("save contents"));

    await createZipArchive(source, archive);
    await mkdir(destination);
    await extractZipArchive(archive, destination);

    expect(await readFile(path.join(destination, "subfolder", "map data.bin"), "utf8")).toBe("save contents");
  });
});
