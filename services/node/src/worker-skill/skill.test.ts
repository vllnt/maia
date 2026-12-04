import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { workerToolDefinitions } from "@maiaos/protocol";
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
  "73395bf5b68ff806f58fc1fa4db59c1e85fb0d1a2e88090a3ee5680243379db5";

/** The 4 board rules: each with the phrase of the Skill that carries it. */
const BOARD_RULES: readonly (readonly [rule: string, phrase: string])[] = [
  [
    "create or claim a task before starting work",
    "Create or claim a task before you start work.",
  ],
  [
    "log progress in the task's thread",
    "Log progress in the task's thread with `board_message_reply`.",
  ],
  [
    "settle with an evidence link",
    "Settle with an evidence link: `board_task_complete` with a `result` naming the pull request, commit or other evidence; `board_task_fail` with a `reason`.",
  ],
  [
    "never hold work without a task",
    "Never hold work without a task. `board_task_release` a task you will not finish.",
  ],
];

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

  it("teaches an orchestrator its own-child tools and bounds, and a worker none", () => {
    const { markdown } = MAIA_WORKER_SKILL;
    [
      "session_create",
      "session_start",
      "turn_send",
      "turn_show",
      "session_stop",
    ].forEach((tool) => {
      expect(markdown).toContain(`\`${tool}\``);
    });
    expect(markdown).toMatch(/Orchestrator only/u);
    expect(markdown).toMatch(
      /own\s+children, within the depth and child caps/u,
    );
    expect(markdown).toContain("`goal_set`");
    expect(markdown).toMatch(/`saturated`, wait; do not loop/u);
    expect(markdown).toMatch(/A worker does not create or steer Sessions/u);
  });

  it("teaches the 4 board rules, and a missing one is named", () => {
    const text = MAIA_WORKER_SKILL.markdown.replaceAll(/\s+/gu, " ");
    const missing = BOARD_RULES.filter(([, phrase]) => !text.includes(phrase));
    expect(
      missing.map(([rule]) => rule),
      "board rules missing from the Skill",
    ).toEqual([]);
  });

  it("tells a coding worker the Git directory is read-only and archive commits", () => {
    const text = MAIA_WORKER_SKILL.instructions.replaceAll(/\s+/gu, " ");
    expect(text).toContain(
      "in a coding Session the worktree's Git directory is read-only, so `git commit` fails. Leave changes uncommitted: `session archive` commits them to the Session's branch. Never fail a task or ask for Git access for it.",
    );
  });

  it("tells a Session its tools load in groups and how to load one", () => {
    const text = MAIA_WORKER_SKILL.instructions.replaceAll(/\s+/gu, " ");
    expect(text).toContain(
      "Tools below load by group: `session_tools_show` names the groups, and `load: [group]` adds one.",
    );
    expect(workerToolDefinitions().map(({ name }) => name)).toContain(
      "session_tools_show",
    );
  });

  it("names only board tools the worker MCP registers, and a stray one is named", () => {
    const registered = new Set(workerToolDefinitions().map(({ name }) => name));
    const named = new Set(
      MAIA_WORKER_SKILL.markdown.match(/\bboard_[a-z_]+/gu) ?? [],
    );
    expect(
      [...named].filter((tool) => !registered.has(tool)),
      "board tools the Skill names but the worker MCP does not register",
    ).toEqual([]);
  });

  it("names its folder and stays within the 4 KiB budget", () => {
    expect(MAIA_WORKER_SKILL.markdown).toMatch(/^---\nname: maia-worker\n/u);
    expect(WORKER_SKILL_WORKTREE_PATH).toBe(
      `.agents/skills/${MAIA_WORKER_SKILL.name}/SKILL.md`,
    );
    expect(Buffer.byteLength(MAIA_WORKER_SKILL.markdown)).toBeLessThanOrEqual(
      4096,
    );
  });
});
