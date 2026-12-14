import { describe, expect, it } from "vitest";
import { hasDiscordAccess } from "../src/discord/permissions.js";

const policy = {
  adminUserIds: [],
  adminRoleIds: ["streamer"],
  managerRoleIds: ["moderadores"],
  viewerRoleIds: ["verificados"],
};

describe("Discord role access", () => {
  it("grants Streamer full access", () => {
    for (const access of ["read", "manage", "admin"] as const)
      expect(hasDiscordAccess("user", ["streamer"], access, policy)).toBe(true);
  });

  it("grants Moderadores management and read access", () => {
    expect(hasDiscordAccess("user", ["moderadores"], "read", policy)).toBe(true);
    expect(hasDiscordAccess("user", ["moderadores"], "manage", policy)).toBe(true);
    expect(hasDiscordAccess("user", ["moderadores"], "admin", policy)).toBe(false);
  });

  it("keeps Verificados read-only", () => {
    expect(hasDiscordAccess("user", ["verificados"], "read", policy)).toBe(true);
    expect(hasDiscordAccess("user", ["verificados"], "manage", policy)).toBe(false);
    expect(hasDiscordAccess("user", ["verificados"], "admin", policy)).toBe(false);
  });

  it("denies members without an authorized role", () => {
    expect(hasDiscordAccess("user", [], "read", policy)).toBe(false);
    expect(hasDiscordAccess("user", ["unknown"], "manage", policy)).toBe(false);
  });

  it("grants configured admin users the full policy", () => {
    expect(hasDiscordAccess("owner", [], "admin", { ...policy, adminUserIds: ["owner"] })).toBe(true);
  });
});
