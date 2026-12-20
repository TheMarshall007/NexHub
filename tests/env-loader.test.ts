import { describe, expect, it } from "vitest";
import { applyDotenvValues } from "../src/config/environment.js";

describe("dotenv environment precedence", () => {
  it("fills an inherited empty RCON variable from the selected dotenv file", () => {
    const environment: NodeJS.ProcessEnv = { PZ_NOVO_MUNDO_RCON_PASSWORD: "" };

    applyDotenvValues({ PZ_NOVO_MUNDO_RCON_PASSWORD: "local-rcon-secret" }, environment);

    expect(environment["PZ_NOVO_MUNDO_RCON_PASSWORD"]).toBe("local-rcon-secret");
  });

  it("fills missing variables from dotenv", () => {
    const environment: NodeJS.ProcessEnv = {};

    applyDotenvValues({ PZ_NOVO_MUNDO_RCON_PASSWORD: "local-rcon-secret" }, environment);

    expect(environment["PZ_NOVO_MUNDO_RCON_PASSWORD"]).toBe("local-rcon-secret");
  });

  it("preserves non-empty values inherited from the process", () => {
    const environment: NodeJS.ProcessEnv = { PZ_NOVO_MUNDO_RCON_PASSWORD: "process-secret" };

    applyDotenvValues({ PZ_NOVO_MUNDO_RCON_PASSWORD: "file-secret" }, environment);

    expect(environment["PZ_NOVO_MUNDO_RCON_PASSWORD"]).toBe("process-secret");
  });

  it("does not throw or alter the environment when dotenv is unavailable", () => {
    const environment: NodeJS.ProcessEnv = { PZ_NOVO_MUNDO_RCON_PASSWORD: "" };

    applyDotenvValues(undefined, environment);

    expect(environment["PZ_NOVO_MUNDO_RCON_PASSWORD"]).toBe("");
  });
});
