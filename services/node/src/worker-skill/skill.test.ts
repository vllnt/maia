import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { MAIA_WORKER_SKILL, WORKER_SKILL_WORKTREE_PATH } from "./skill.js";

const reviewedCopy = fileURLToPath(
  new URL(
    "../../../../plugins/maia/worker-skills/maia-worker/SKILL.md",
    import.meta.url,
  ),
);

describe("the maia-worker Skill", () => {
  it("is the reviewed plugin copy, byte for byte, with its SHA-256 digest", () => {
    const bytes = readFileSync(reviewedCopy);
    expect(MAIA_WORKER_SKILL.markdown).toBe(bytes.toString("utf8"));
    expect(MAIA_WORKER_SKILL.digest).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
  });

  it("names its folder and stays within the 1.5 KiB budget", () => {
    expect(MAIA_WORKER_SKILL.markdown).toMatch(/^---\nname: maia-worker\n/u);
    expect(WORKER_SKILL_WORKTREE_PATH).toBe(
      `.agents/skills/${MAIA_WORKER_SKILL.name}/SKILL.md`,
    );
    expect(Buffer.byteLength(MAIA_WORKER_SKILL.markdown)).toBeLessThanOrEqual(
      1536,
    );
  });
});
