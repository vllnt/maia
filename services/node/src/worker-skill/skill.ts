import { maiaSkillOf } from "../maia-skills/index.js";

/**
 * The `maia-worker` Skill the Node injects into coding Sessions: the Maia
 * skill embedded from its one source,
 * `plugins/maia/worker-skills/maia-worker/SKILL.md`. It teaches a worker the
 * MCP tools its Session credential reaches and the board rules for working a
 * task.
 */
const { digest, markdown, name } = maiaSkillOf("maia-worker");

export type WorkerSkill = {
  readonly digest: string;
  /** The body after the front matter, which Codex workers get as instructions. */
  readonly instructions: string;
  readonly markdown: string;
  readonly name: string;
};

export const MAIA_WORKER_SKILL: WorkerSkill = {
  digest,
  instructions: markdown.slice(markdown.indexOf("\n---\n") + 5).trim(),
  markdown,
  name,
};

/** Whether a launch's preparation injected this exact Skill. */
export const workerSkillInjected = (
  skills: readonly { readonly digest: string; readonly name: string }[],
): boolean =>
  skills.some(
    (skill) =>
      skill.name === MAIA_WORKER_SKILL.name &&
      skill.digest === MAIA_WORKER_SKILL.digest,
  );

/**
 * Where a coding Session worktree holds the Skill: the project Skills folder
 * Codex reads (Pi and Cursor read it too), the same layout `skills@1.7.0 add --copy` writes
 * for them. Git ignores it through the repository's `info/exclude`.
 */
export const WORKER_SKILL_WORKTREE_PATH = ".agents/skills/maia-worker/SKILL.md";

/** The `info/exclude` line that keeps the Skill folder out of Git. */
export const WORKER_SKILL_EXCLUDE_PATTERN = "/.agents/skills/maia-worker/";
