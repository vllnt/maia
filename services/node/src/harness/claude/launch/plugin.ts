import { dirname, join } from "node:path";

import { Effect, type FileSystem, type PlatformError } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  readSessionSkillFiles,
  type SessionSkill,
} from "../../../skills-sync/index.js";
import {
  MAIA_WORKER_SKILL,
  workerSkillInjected,
} from "../../../worker-skill/index.js";
import type { ActivationPreparation } from "../../conversation/index.js";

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
 * A Session's own plugin folder, when its launch carries synced Skills:
 * written afresh each launch, beside the shared worker Skill folder.
 */
export const claudeSessionPluginDirectory = (
  nodePrivateRoot: string,
  sessionId: string,
): string =>
  join(nodePrivateRoot, "harness", "claude", "session-skills", sessionId);

/** Writes one file of the plugin, its folders first. */
const writePluginFile = (
  files: FileSystem.FileSystem,
  path: string,
  bytes: Uint8Array,
) =>
  files
    .makeDirectory(dirname(path), { mode: 0o700, recursive: true })
    .pipe(Effect.andThen(files.writeFile(path, bytes, { mode: 0o600 })));

/** The plugin's files: its manifest, the worker Skill when given, and each synced Skill's files. */
const sessionPluginFiles = (
  files: FileSystem.FileSystem,
  worker: boolean,
  synced: readonly SessionSkill[],
) =>
  Effect.forEach(synced, (skill) =>
    readSessionSkillFiles(files, skill).pipe(
      Effect.map((read) =>
        read.map((file) => ({
          bytes: file.bytes,
          path: join("skills", skill.name, file.path),
        })),
      ),
    ),
  ).pipe(
    Effect.map((skills) => [
      { bytes: encode(manifest), path: join(".claude-plugin", "plugin.json") },
      ...(worker
        ? [
            {
              bytes: encode(MAIA_WORKER_SKILL.markdown),
              path: join("skills", MAIA_WORKER_SKILL.name, "SKILL.md"),
            },
          ]
        : []),
      ...skills.flat(),
    ]),
  );

const encode = (text: string) => new TextEncoder().encode(text);

/** Writes the Session's plugin folder afresh; nothing of an earlier launch stays. */
const writeSessionPlugin = Effect.fn("ClaudeSession.writeSessionPlugin")(
  function* (
    files: FileSystem.FileSystem,
    directory: string,
    content: {
      readonly synced: readonly SessionSkill[];
      readonly worker: boolean;
    },
  ) {
    const planned = yield* sessionPluginFiles(
      files,
      content.worker,
      content.synced,
    );
    yield* files.remove(directory, { force: true, recursive: true });
    yield* Effect.forEach(
      planned,
      (file) => writePluginFile(files, join(directory, file.path), file.bytes),
      { discard: true },
    );
  },
);

/** The shared worker Skill folder, or none; the Session's own folder goes. */
const sharedWorkerPlugin = (
  files: FileSystem.FileSystem,
  directories: { readonly nodePrivateRoot: string; readonly own: string },
  worker: boolean,
) => {
  const shared = claudeWorkerPluginDirectory(directories.nodePrivateRoot);
  return files
    .remove(directories.own, { force: true, recursive: true })
    .pipe(
      Effect.andThen(worker ? writePlugin(files, shared) : Effect.void),
      Effect.as(
        worker
          ? { directory: shared, skills: [CLAUDE_WORKER_SKILL] }
          : undefined,
      ),
    );
};

const pluginUnwritten = () =>
  makeNodeRuntimeError(
    "storage_failed",
    "The Claude worker Skill plugin could not be written.",
  );

/** The Session's own plugin and the Skills Claude names in it. */
const sessionPlugin = (
  files: FileSystem.FileSystem,
  directory: string,
  content: {
    readonly synced: readonly SessionSkill[];
    readonly worker: boolean;
  },
) =>
  writeSessionPlugin(files, directory, content).pipe(
    Effect.as({
      directory,
      skills: [
        ...(content.worker ? [CLAUDE_WORKER_SKILL] : []),
        ...content.synced.map((skill) => `${PLUGIN_NAME}:${skill.name}`),
      ],
    }),
  );

/**
 * The plugin carrying the `maia-worker` Skill when this launch's
 * preparation injected that exact Skill, and the synced Skills it gives;
 * none when it gives neither. A host-authority Session always gets the
 * worker Skill, since it always gets the worker tools. A launch with synced
 * Skills writes the Session's own plugin folder; one without removes it
 * and uses the shared worker folder.
 */
export const claudeWorkerPlugin = (
  files: FileSystem.FileSystem,
  preparation: ActivationPreparation | undefined,
  launch: {
    readonly host: boolean;
    readonly nodePrivateRoot: string;
    readonly sessionId: string;
  },
): Effect.Effect<ClaudeWorkerPlugin | undefined, NodeRuntimeError> => {
  const worker = launch.host || workerSkillInjected(preparation?.skills ?? []);
  const synced = preparation?.syncedSkills ?? [];
  const own = claudeSessionPluginDirectory(
    launch.nodePrivateRoot,
    launch.sessionId,
  );
  const written: Effect.Effect<
    ClaudeWorkerPlugin | undefined,
    NodeRuntimeError | PlatformError.PlatformError
  > =
    synced.length === 0
      ? sharedWorkerPlugin(
          files,
          { nodePrivateRoot: launch.nodePrivateRoot, own },
          worker,
        )
      : sessionPlugin(files, own, { synced, worker });
  return written.pipe(Effect.mapError(() => pluginUnwritten()));
};
