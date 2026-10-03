import { createHash } from "node:crypto";

/**
 * The `maia-worker` Skill the Node injects into coding Sessions, byte for byte
 * the reviewed copy in `plugins/maia/worker-skills/maia-worker/SKILL.md` (a
 * test keeps them equal). It teaches a worker the MCP tools its Session credential reaches.
 */
const markdown = `---
name: maia-worker
description: Use inside a Maia coding Session to check your permissions and lease ports through Maia MCP tools.
---

# Maia worker

Use the \`maia_worker\` MCP server. The harness starts it outside your tool
sandbox with this Session's credential. Tool names may have the prefix
\`mcp__maia_worker__\`. Do not run the CLI from the sandbox or seek the owner's
credential. Never print credentials or change the server configuration.

- \`context_show\`: call with \`{}\` first. Read \`actorId\`, \`related.sessionId\`,
  \`related.workspaceId\` and \`allowedActions\`.
- \`session_list\`: lists only your Project. Start with \`afterCursor: "0"\`.
- \`node_status\`: call with \`{}\` to check the Node.
- \`port_lease_acquire\`: pass a unique \`commandId\`, a \`purpose\` and \`count: 1\`.
  The Node binds the lease to this Session. Bind only leased ports.
- \`port_lease_list\`: list your leases and their revisions.
- \`port_lease_renew\`: pass \`commandId\`, \`leaseId\` and \`expectedRevision\`.
- \`port_lease_release\`: pass \`commandId\` and \`leaseId\` when finished.

Use each tool's input schema. Retry a mutation with the same command ID and
input after an uncertain result. MCP exposes only worker operations; a person
creates children, starts them, sends turns and answers approvals.

A \`guard_\` error names a Project limit: report it, do not retry. Authentication
or permission errors: stop and report. If the MCP server is unavailable, say
so and continue work that does not need Maia. Never widen the sandbox.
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
