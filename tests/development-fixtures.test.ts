import path from "node:path";
import { describe, expect, it } from "vitest";
import { isDevelopmentFixture } from "../src/services/development-fixtures.js";

const root = path.resolve("C:/nexhost-dev");
const data = path.join(root, "data-development");
const server = {
  id: "fixture-zomboid",
  adapter: "project-zomboid" as const,
  executablePath: path.join(root, "fixtures", "pz-fixture-server.exe"),
  workingDirectory: path.join(root, "fixtures"),
  args: ["FixtureDedicatedServer.dll"],
  profiles: [{
    id: "default-fixture-zomboid",
    name: "Project Zomboid (fixture)",
    executablePath: path.join(root, "fixtures", "pz-fixture-server.exe"),
    workingDirectory: path.join(root, "fixtures"),
    args: ["FixtureDedicatedServer.dll"],
    saveDirectory: path.join(data, "dev-fixtures", "pz", "save"),
  }],
  host: "127.0.0.1",
  gamePort: 41991,
  monitoringPort: undefined,
  rconPort: 41993,
  rconPasswordEnv: "NEXHOST_FIXTURE_RCON_PASSWORD",
  environmentReferences: { NX_FIXTURE_ROOT: "NEXHOST_FIXTURE_PZ_ROOT", NX_FIXTURE_MODE: "NEXHOST_FIXTURE_PZ_MODE" },
  saveDirectory: path.join(data, "dev-fixtures", "pz", "save"),
  logDirectory: path.join(data, "dev-fixtures", "pz", "logs"),
};
const context = {
  channel: "development",
  appRoot: root,
  dataDir: data,
  executablePath: path.join(root, "runtime", "node.exe"),
};

describe("isolated development fixture guard", () => {
  it("accepts only the bundled local simulator configuration", () => {
    expect(isDevelopmentFixture(server, context)).toBe(true);
  });

  it("rejects a real game executable, a modified launch command, or an external save", () => {
    expect(isDevelopmentFixture({ ...server, executablePath: "C:/Games/enshrouded_server.exe" }, context)).toBe(false);
    expect(isDevelopmentFixture({ ...server, args: ["C:/Games/StartServer64.bat"] }, context)).toBe(false);
    expect(isDevelopmentFixture({ ...server, saveDirectory: "C:/Users/test/real-save" }, context)).toBe(false);
    expect(isDevelopmentFixture({ ...server, logDirectory: "C:/Users/test/real-logs" }, context)).toBe(false);
    expect(isDevelopmentFixture({ ...server, host: "26.144.220.107" }, context)).toBe(false);
    expect(isDevelopmentFixture({ ...server, gamePort: 16261 }, context)).toBe(false);
    expect(
      isDevelopmentFixture({
        ...server,
        profiles: [
          ...server.profiles,
          {
            ...server.profiles[0]!,
            id: "real-world",
            executablePath: "C:/Games/StartServer64.bat",
          },
        ],
      }, context),
    ).toBe(false);
  });

  it("does not apply fixture-only rules to the stable channel", () => {
    expect(isDevelopmentFixture({ ...server, id: "real-server" }, { ...context, channel: "stable" })).toBe(true);
  });
});
