import { join } from "node:path";

import { Effect, type FileSystem } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { MAIA_WORKER_SKILL } from "../../worker-skill/index.js";
import type { ActivationPreparation } from "../conversation/index.js";

/**
 * Claude Code under Maia's worker profile loads no user or project settings,
 * so it reads no `CLAUDE_CONFIG_DIR/skills` or `.claude/skills` folder; a
 * plugin passed at launch is its one Skills source. Maia writes this plugin
 * in the Node's private state and passes it without MCP discovery.
 */
const PLUGIN_NAME = "maia";

/** The plugin-qualified name Claude gives the Skill. */
export const CLAUDE_WORKER_SKILL = `${PLUGIN_NAME}:${MAIA_WORKER_SKILL.name}`;

const manifest = `${JSON.stringify({
  description: "Maia's worker Skills for coding Sessions.",
  name: PLUGIN_NAME,
  version: "0.0.0",
})}\n`;

/** One folder per Skill digest, shared by every Session of this Node. */
export const claudeWorkerPluginDirectory = (nodePrivateRoot: string): string =>
  join(
    nodePrivateRoot,
    "harness",
    "claude",
    "worker-skills",
    MAIA_WORKER_SKILL.digest.slice(0, 32),
  );

const writeIfChanged = (
  files: FileSystem.FileSystem,
  path: string,
  content: string,
) =>
  files.readFileString(path).pipe(
    Effect.catch(() => Effect.succeed("")),
    Effect.flatMap((current) =>
      current === content
        ? Effect.void
        : files.writeFileString(path, content, { mode: 0o600 }),
    ),
  );

const writePlugin = Effect.fn("ClaudeSession.writeWorkerPlugin")(function* (
  files: FileSystem.FileSystem,
  directory: string,
) {
  const skillDirectory = join(directory, "skills", MAIA_WORKER_SKILL.name);
  yield* files.makeDirectory(join(directory, ".claude-plugin"), {
    mode: 0o700,
    recursive: true,
  });
  yield* files.makeDirectory(skillDirectory, { mode: 0o700, recursive: true });
  yield* writeIfChanged(
    files,
    join(directory, ".claude-plugin", "plugin.json"),
    manifest,
  );
  yield* writeIfChanged(
    files,
    join(skillDirectory, "SKILL.md"),
    MAIA_WORKER_SKILL.markdown,
  );
});

/** Maia's worker Skill plugin folder and the Skills Claude names in it. */
export type ClaudeWorkerPlugin = {
  readonly directory: string;
  readonly skills: readonly string[];
};

/**
 * The plugin carrying the `maia-worker` Skill when this launch's
 * preparation injected that exact Skill, written or repaired first; none
 * otherwise.
 */
export const claudeWorkerPlugin = (
  files: FileSystem.FileSystem,
  nodePrivateRoot: string,
  preparation?: ActivationPreparation,
): Effect.Effect<ClaudeWorkerPlugin | undefined, NodeRuntimeError> => {
  const injected = (preparation?.skills ?? []).some(
    (skill) =>
      skill.name === MAIA_WORKER_SKILL.name &&
      skill.digest === MAIA_WORKER_SKILL.digest,
  );
  if (!injected) return Effect.undefined;
  const directory = claudeWorkerPluginDirectory(nodePrivateRoot);
  return writePlugin(files, directory).pipe(
    Effect.as({ directory, skills: [CLAUDE_WORKER_SKILL] }),
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "storage_failed",
        "The Claude worker Skill plugin could not be written.",
      ),
    ),
  );
};
