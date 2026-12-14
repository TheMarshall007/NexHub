import { describe, expect, it } from "vitest";
import { groupBackupsByProfile } from "../web/src/backup-groups.js";

describe("backup history groups", () => {
  it("shows backups under their own world and preserves empty worlds", () => {
    const groups = groupBackupsByProfile(
      [
        { id: "old", name: "Mundo Antigo" },
        { id: "new", name: "Mundo Novo" },
        { id: "future", name: "Mundo vazio" },
      ],
      [
        { id: "backup-new", profileId: "new" },
        { id: "backup-old", profileId: "old" },
      ],
    );

    expect(groups).toEqual([
      { profile: { id: "old", name: "Mundo Antigo" }, backups: [{ id: "backup-old", profileId: "old" }] },
      { profile: { id: "new", name: "Mundo Novo" }, backups: [{ id: "backup-new", profileId: "new" }] },
      { profile: { id: "future", name: "Mundo vazio" }, backups: [] },
    ]);
  });
});
