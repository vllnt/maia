import { describe, expect, it } from "vitest";

import { NIGHTLY_1, NIGHTLY_2 } from "../../testing/release-fixture.js";

import { formatRelease } from "./text.js";

describe("the text of a clean-up", () => {
  const install = {
    alreadyInstalled: true,
    command: "release.install",
    schema: "maia.release/v1",
    version: NIGHTLY_1,
  } as const;

  it("names why nothing was removed", () => {
    const text = formatRelease({
      ...install,
      pruned: {
        failed: [],
        kept: [],
        removed: [],
        skipped: "The restore point is incomplete. Nothing was removed.",
      },
    });
    expect(text).toBe(
      `${NIGHTLY_1} is already installed; nothing was changed.\nThe restore point is incomplete. Nothing was removed.\n`,
    );
  });

  it("does not say nothing was changed above a removal that failed partway", () => {
    const text = formatRelease({
      ...install,
      pruned: {
        failed: [{ error: "Operation not permitted", version: NIGHTLY_2 }],
        kept: [],
        removed: [],
      },
    });
    expect(text).toBe(
      `${NIGHTLY_1} is already installed.\nCould not remove ${NIGHTLY_2}: Operation not permitted\n`,
    );
  });
});

describe("the text of a switch back that restores a backup", () => {
  const BACKUP = `migration-v138-${"e".repeat(32)}.sqlite`;
  const plan = {
    artifacts: { projectSha256: "a".repeat(64), tarballs: [] },
    digest: "f".repeat(64),
    from: "0.1.0-canary.2",
    interpreter: "/usr/bin/node",
    profile: "default",
    restore: { backup: BACKUP, schemaVersion: 138 },
    state: {
      fingerprint: "c".repeat(64),
      schemaVersion: 146,
      verdict: "newer",
    },
    to: "0.1.0-canary.1",
    unchanged: false,
  } as const;

  it("names the backup and its schema in the preview", () => {
    const text = formatRelease({
      applied: false,
      command: "release.use",
      plan,
      schema: "maia.release/v1",
    });
    expect(text).toContain("data         newer (schema 146)");
    expect(text).toContain(
      `restore      migration-backups/${BACKUP} (schema 138), before the switch`,
    );
  });

  it("says what the restore did before the selection", () => {
    const text = formatRelease({
      applied: true,
      command: "release.use",
      plan,
      restored: "The data was restored.",
      schema: "maia.release/v1",
    });
    expect(text).toMatch(
      /^The data was restored\.\nSelected 0\.1\.0-canary\.1/u,
    );
  });
});
