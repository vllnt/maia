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

/** Changing the Skill means reviewing it again and pinning its new digest. */
const REVIEWED_DIGEST =
  "d186bac7992df26532b89c30536e9cebdb4566afbd39106c9c8bada8ef7436f3";

describe("the maia-worker Skill", () => {
  it("is the reviewed plugin copy, byte for byte, with its SHA-256 digest", () => {
    const bytes = readFileSync(reviewedCopy);
    expect(MAIA_WORKER_SKILL.markdown).toBe(bytes.toString("utf8"));
    expect(MAIA_WORKER_SKILL.digest).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
  });

  it("is the reviewed revision, without a forced first tool call", () => {
    expect(MAIA_WORKER_SKILL.digest).toBe(REVIEWED_DIGEST);
    expect(MAIA_WORKER_SKILL.markdown).not.toMatch(/\bfirst\b/u);
  });

  it("gives Codex its body, without the front matter, as instructions", () => {
    expect(MAIA_WORKER_SKILL.instructions).toBe(
      MAIA_WORKER_SKILL.markdown.split("\n---\n")[1]?.trim(),
    );
    expect(MAIA_WORKER_SKILL.instructions).toMatch(/^# Maia worker\n/u);
    expect(MAIA_WORKER_SKILL.instructions).toMatch(/widen the sandbox\.$/u);
    // Printable ASCII and newlines: JSON quoting is then a valid TOML string.
    expect(MAIA_WORKER_SKILL.instructions).toMatch(/^[\n\u0020-\u007E]*$/u);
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
