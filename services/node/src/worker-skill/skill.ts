import { createHash } from "node:crypto";

/**
 * The `maia-worker` Skill the Node injects into coding Sessions, byte for byte
 * the reviewed copy in `plugins/maia/worker-skills/maia-worker/SKILL.md` (a
 * test keeps them equal). It teaches a worker the `maia` commands its
 * Session credential reaches.
 */
const markdown = `---
name: maia-worker
description: Use inside a Maia Session to reach the Maia Node with the maia CLI, such as checking what you may do, leasing a port or creating a child Session.
---

# Maia worker

\`maia\` acts as this Session with the credential in \`MAIA_SESSION_CREDENTIAL\`.
Always pass \`--json\`; never pass \`--profile\` or \`--node\`.

- \`maia --json context show\`: your \`actorId\`, \`related.sessionId\`,
  \`related.workspaceId\` and \`allowedActions\`, the operations you may call.
- \`maia --json status\`: the Node is up.
- \`maia --json port lease --purpose <label>\` returns a port; bind only leased
  ports. Also \`maia --json port list\`, \`maia --json port renew <lease-id>
--expected-revision <revision>\` and \`maia --json port release <lease-id>\`.
- If \`allowedActions\` has \`session.create\`: \`maia --json session create
<workspace-id> --executor <codex-cli|claude-code> --command-id <id>\` creates
  a reading child in your own Workspace; retry with the same command id. A
  person starts it, sends its turns and reads its results; skip \`--message\`
  and \`--from-file\`, which also start and send.

The Project's limits (defaults: depth 1, so no children; 8 live children and 8
port leases per Session) fail with a \`guard_\` error code that names the limit
(exit 75, depth 70): report it, do not retry.

Exit 77: not permitted; stop and report. Exit 69 or "Operation not
permitted": your sandbox cannot reach the Node; say so and go on without it.
`;

export type WorkerSkill = {
  readonly digest: string;
  readonly markdown: string;
  readonly name: string;
};

export const MAIA_WORKER_SKILL: WorkerSkill = {
  digest: createHash("sha256").update(markdown).digest("hex"),
  markdown,
  name: "maia-worker",
};

/**
 * Where a coding Session worktree holds the Skill: the project Skills folder
 * Codex reads (Pi and Cursor read it too), the same layout `skills@1.7.0 add --copy` writes
 * for them. Git ignores it through the repository's `info/exclude`.
 */
export const WORKER_SKILL_WORKTREE_PATH = ".agents/skills/maia-worker/SKILL.md";

/** The `info/exclude` line that keeps the Skill folder out of Git. */
export const WORKER_SKILL_EXCLUDE_PATTERN = "/.agents/skills/maia-worker/";
