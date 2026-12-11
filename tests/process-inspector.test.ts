import path from "node:path";
import { describe, expect, it } from "vitest";
import { serverConfigSchema } from "../src/domain/server.js";
import { findConfiguredProcesses, type ProcessIdentity } from "../src/services/process-inspector.js";

describe("configured server process identity", () => {
  it("matches a launcher path and ignores unrelated processes in the same directory", () => {
    const server = serverConfigSchema.parse({
      id: "pz-world",
      name: "PZ World",
      game: "Project Zomboid",
      adapter: "project-zomboid",
      executablePath: "C:\\Servers\\World\\start-server.bat",
      workingDirectory: "C:\\Servers\\World",
    });
    const processes: ProcessIdentity[] = [
      {
        pid: 101,
        executablePath: "C:\\Windows\\System32\\cmd.exe",
        commandLine: 'cmd.exe /c "C:\\Servers\\World\\start-server.bat"',
        workingDirectory: null,
      },
      {
        pid: 102,
        executablePath: "C:\\Windows\\System32\\cmd.exe",
        commandLine: "cmd.exe /c maintenance.bat",
        workingDirectory: "C:\\Servers\\World",
      },
    ];
    expect(findConfiguredProcesses(server, processes).map((processInfo) => processInfo.pid)).toEqual([101]);
  });

  it("matches configured JAR arguments and avoids a different server configuration", () => {
    const server = serverConfigSchema.parse({
      id: "java-world",
      name: "Java World",
      game: "Fixture",
      adapter: "generic",
      executablePath: "C:\\Servers\\world.jar",
      workingDirectory: "C:\\Servers",
      args: ["--world", "primary"],
    });
    const processInfo: ProcessIdentity = {
      pid: 202,
      executablePath: path.resolve("C:\\Program Files\\Java\\bin\\java.exe"),
      commandLine: 'java.exe -jar "C:\\Servers\\world.jar" --world primary',
      workingDirectory: null,
    };
    expect(findConfiguredProcesses(server, [processInfo])).toHaveLength(1);
    expect(
      findConfiguredProcesses(server, [
        { ...processInfo, commandLine: "java.exe -jar C:\\Servers\\world.jar --world backup" },
      ]),
    ).toHaveLength(0);
  });
});
