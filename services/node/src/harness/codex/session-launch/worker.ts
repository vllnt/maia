import { MAIA_WORKER_SKILL } from "../../../worker-skill/index.js";
import {
  CODEX_CODING_APPROVAL_POLICY,
  CODEX_NEVER_APPROVAL_POLICY,
} from "../approvals/index.js";

import {
  codexReadOnlyProfileArguments,
  type CodexSandboxPaths,
  type CodexWriteGrants,
  codexWriteProfileArguments,
} from "./sandbox.js";

/**
 * Codex 0.160 keeps its blocking question tool, which Maia holds for a
 * person, to Plan mode unless this feature is on; without it a coding
 * worker falls back to a non-blocking variant that never reaches anyone.
 */
export const CODEX_WORKER_ENABLED_FEATURES = [
  "default_mode_request_user_input",
] as const;

/**
 * A reading worker, or a coding worker with what its profile grants,
 * whether a person can answer its questions; either with the paths its
 * profile names beside its grants. Its instructions are the worker Skill's,
 * when its launch injected it, and its Agent's.
 */
export type CodexWorkerProfile = {
  readonly instructions?: string;
  readonly sandbox: CodexSandboxPaths;
} & (
  | { readonly access: "read" }
  | {
      readonly access: "write";
      readonly asks: boolean;
      readonly grants: CodexWriteGrants;
    }
);

/**
 * Vendor capabilities a worker never gets: each runs outside the permission
 * profile, reaches the network, or reads other projects' memory.
 */
export const CODEX_WORKER_DISABLED_FEATURES = [
  "apps",
  "browser_use",
  "browser_use_external",
  "computer_use",
  "hooks",
  "image_generation",
  "in_app_browser",
  "memories",
  "multi_agent",
  "plugins",
  "remote_plugin",
  "skill_mcp_dependency_install",
  "tool_suggest",
] as const;

/**
 * Prompt sections a worker cannot use, which Codex re-sends on every model
 * call: the Skills list (the profile denies the home folder holding the
 * user's Skills; a coding worker gets the worker Skill as developer
 * instructions instead), the bundled system Skills, and the multi-agent
 * messages `--disable multi_agent` leaves in. Checked against Codex 0.160,
 * which ignores unknown `skills` keys: re-measure with
 * `codex debug prompt-input` when the qualified version changes.
 */
export const CODEX_WORKER_PROMPT_ARGUMENTS = [
  "-c",
  "skills.include_instructions=false",
  "-c",
  "skills.bundled.enabled=false",
  "-c",
  "agents.enabled=false",
] as const;

/**
 * The worker Skill as developer instructions, under a line naming it, for
 * a Codex Session whose own Skills list cannot show it.
 */
export const CODEX_WORKER_SKILL_INSTRUCTIONS = `# Skill: ${MAIA_WORKER_SKILL.name}\n\n${MAIA_WORKER_SKILL.instructions}`;

/** The instructions a profile carries: each present part, in order. */
export const codexInstructions = (
  parts: readonly (string | undefined)[],
): Pick<CodexWorkerProfile, "instructions"> => {
  const present = parts.filter((part) => part !== undefined);
  return present.length === 0 ? {} : { instructions: present.join("\n\n") };
};

/**
 * Names a coding worker's synced Skills in its instructions, since Codex's
 * own Skills list stays off: that list would also show the person's own
 * Skills. None without synced Skills (D-234).
 */
export const codexSyncedSkillsInstructions = (
  skills: readonly { readonly description?: string; readonly name: string }[],
): string | undefined =>
  skills.length === 0
    ? undefined
    : [
        "# Synced Skills",
        "",
        "Your Maia Node synced these Skills into this worktree. Before a task one of them fits, read its `.agents/skills/<name>/SKILL.md` and follow it.",
        "",
        ...skills.map(({ description, name }) =>
          description === undefined ? `- ${name}` : `- ${name}: ${description}`,
        ),
      ].join("\n");

/** The profile's instructions as developer instructions, replacing the user's own. */
export const instructionArguments = (
  profile: Pick<CodexWorkerProfile, "instructions">,
) =>
  profile.instructions === undefined
    ? []
    : ["-c", `developer_instructions=${JSON.stringify(profile.instructions)}`];

const tomlKey = (name: string): string =>
  /^[\w-]+$/u.test(name) ? name : JSON.stringify(name);

/**
 * `mcp_servers={}` merges into the user's table instead of replacing it, so
 * Maia disables each configured server by name.
 */
export const codexWorkerArguments = (
  disabledMcpServers: readonly string[],
  profile: CodexWorkerProfile,
): readonly string[] => [
  ...CODEX_WORKER_DISABLED_FEATURES.flatMap((feature) => [
    "--disable",
    feature,
  ]),
  ...(profile.access === "write" && profile.asks
    ? CODEX_WORKER_ENABLED_FEATURES.flatMap((feature) => ["--enable", feature])
    : []),
  ...(profile.access === "write"
    ? codexWriteProfileArguments(profile.grants, profile.sandbox)
    : codexReadOnlyProfileArguments(profile.sandbox)),
  "-c",
  profile.access === "write" && profile.asks
    ? CODEX_CODING_APPROVAL_POLICY
    : CODEX_NEVER_APPROVAL_POLICY,
  "-c",
  'web_search="disabled"',
  ...CODEX_WORKER_PROMPT_ARGUMENTS,
  ...instructionArguments(profile),
  ...disabledMcpServers.flatMap((name) => [
    "-c",
    `mcp_servers.${tomlKey(name)}.enabled=false`,
  ]),
];
