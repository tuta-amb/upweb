import assert from "node:assert/strict";
import test from "node:test";
import { backupPrefs, BACKUP_DEFAULTS } from "../src/upweb/backup.mjs";

test("only supported preferences can enter or leave the viewer backup", () => {
  assert.deepEqual(
    backupPrefs({
      ...BACKUP_DEFAULTS,
      upwebChannel: "_-bs",
      upwebToken: "credential",
      upwebViewerBackup: false,
      wacz: [1, 2, 3],
    }),
    { ...BACKUP_DEFAULTS },
  );
  assert.deepEqual(
    backupPrefs({
      upwebChannel: "https://another-site.invalid/",
      upwebCap: Infinity,
      upwebStyles: "true",
      upwebSilent: null,
      upwebOwnedChannels: 1,
      upwebToken: "malformed bearer value",
    }),
    {},
  );
  for (const malformed of [undefined, null, "string", [], 123]) {
    assert.deepEqual(backupPrefs(malformed), {});
  }
});
