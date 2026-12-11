import { describe, expect, it } from "vitest";
import { exportConfiguration, parseImportConfiguration, safeServerConfig } from "../src/cli/config-file.js";
import { serverConfigSchema } from "../src/domain/server.js";
import { normalizeUserPath } from "../src/security/paths.js";
import { suggestServerId, updateDraftField } from "../src/cli/server-wizard.js";

describe("administrative CLI configuration", () => {
  it("suggests normalized IDs and accepts quoted paths", () => {
    expect(suggestServerId("Meu Servidor: São Paulo!")).toBe("meu-servidor-sao-paulo");
    expect(normalizeUserPath(' "C:\\Games\\Meu Servidor\\start.bat" ')).toBe("C:\\Games\\Meu Servidor\\start.bat");
    expect(() => normalizeUserPath('"C:\\bad\\start.bat')).toThrow();
  });

  it("keeps every previous form field when a single field is corrected", () => {
    const before = { name: "Mundo Novo", game: "Project Zomboid", port: 16261, args: ["-Xmx4G"] };
    const after = updateDraftField(before, "port", 16262);
    expect(after).toEqual({ ...before, port: 16262 });
    expect(before.port).toBe(16261);
  });

  it("exports only allowlisted, non-credential configuration fields", () => {
    const server = serverConfigSchema.parse({
      id: "pz-main",
      name: "PZ Main",
      game: "Project Zomboid",
      adapter: "project-zomboid",
      executablePath: "C:\\Games\\pz\\start.bat",
      workingDirectory: "C:\\Games\\pz",
      rconPort: 27016,
      rconPasswordEnv: "PZ_MAIN_SECRET",
      autoShutdownAfterMinutes: 30,
      environmentReferences: { GAME_TOKEN: "LOCAL_GAME_TOKEN" },
    });
    const exported = safeServerConfig(server);
    const serialized = exportConfiguration([server]);
    expect(exported).not.toHaveProperty("rconPasswordEnv");
    expect(exported).not.toHaveProperty("rconPort");
    expect(exported).not.toHaveProperty("autoShutdownAfterMinutes");
    expect(serialized).not.toContain("PZ_MAIN_SECRET");
    expect(serialized).not.toContain("DISCORD_TOKEN");
    expect(parseImportConfiguration(serialized)).toHaveLength(1);
  });

  it("accepts only a bounded server array from import JSON", () => {
    expect(parseImportConfiguration('{"formatVersion":1,"servers":[{"id":"one"}]}')).toEqual([{ id: "one" }]);
    expect(() => parseImportConfiguration("not-json")).toThrow("JSON");
    expect(() => parseImportConfiguration('{"servers":[]}')).toThrow("1 a 100");
  });
});
