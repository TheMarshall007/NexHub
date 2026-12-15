import { describe, expect, it } from "vitest";
import { envSchema } from "../src/config.js";

describe("environment configuration", () => {
  it("allows the Discord integration to remain unconfigured on a fresh install", () => {
    const parsed = envSchema.parse({
      DISCORD_TOKEN: "",
      DISCORD_GUILD_ID: "",
      DISCORD_APPLICATION_ID: "",
      DISCORD_STATUS_CHANNEL_ID: "",
    });

    expect(parsed.DISCORD_TOKEN).toBeUndefined();
    expect(parsed.DISCORD_GUILD_ID).toBeUndefined();
    expect(parsed.DISCORD_APPLICATION_ID).toBeUndefined();
    expect(parsed.DISCORD_STATUS_CHANNEL_ID).toBeUndefined();
  });
});
