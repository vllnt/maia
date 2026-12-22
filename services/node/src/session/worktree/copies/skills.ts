import { join } from "node:path";

import { Effect, FileSystem, Option } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  type SessionSkill,
  type SessionSkillFile,
  skillDescriptionOf,
  type SkippedSessionSkill,
} from "../../../skills-sync/index.js";
import {
  MAIA_WORKER_SKILL,
  WORKER_SKILL_EXCLUDE_PATTERN,
  WORKER_SKILL_WORKTREE_PATH,
} from "../../../worker-skill/index.js";
import { pathKind, readRegularFile, writeNewFile } from "../files/index.js";

import { makeRealFolders, sameBytes } from "./folders.js";

export const SKILL_FILE_MODE = 0o644;

const skillBytes = new TextEncoder().encode(MAIA_WORKER_SKILL.markdown);

export const notWritten = (reason: string): NodeRuntimeError =>
  makeNodeRuntimeError(
    "path_invalid",
    `The maia-worker Skill was not injected: ${reason}`,
  );

/**
 * Adds the Skill folder to the repository's `info/exclude`, which Git reads
 * for every worktree of the repository, once. It changes a regular file,
 * never a link, keeps every line it found, and replaces the file whole
 * through a file named after the Session, so a concurrent Git command never
 * sees it half written.
 */
const appendExclude = Effect.fn("SessionWorktree.excludeWorkerSkill")(
  function* (
    fileSystem: FileSystem.FileSystem,
    gitCommonDirectory: string,
    sessionId: string,
  ) {
    const directory = join(gitCommonDirectory, "info");
    const path = join(directory, "exclude");
    const kind = yield* pathKind(path);
    if (kind !== "file" && kind !== "missing")
      return yield* Effect.fail(notWritten("info/exclude is not a file."));
    const current =
      kind === "missing" ? "" : yield* fileSystem.readFileString(path);
    if (current.split(/\r?\n/u).includes(WORKER_SKILL_EXCLUDE_PATTERN)) return;
    const separator = current === "" || current.endsWith("\n") ? "" : "\n";
    const staged = `${path}.maia-${sessionId}`;
    yield* fileSystem.makeDirectory(directory, { recursive: true });
    yield* fileSystem.writeFileString(
      staged,
      `${current}${separator}# Maia: the worker Skill of coding Sessions\n${WORKER_SKILL_EXCLUDE_PATTERN}\n`,
    );
    yield* fileSystem.rename(staged, path);
  },
);

export const ensureExcluded = (
  fileSystem: FileSystem.FileSystem,
  gitCommonDirectory: string,
  sessionId: string,
): Effect.Effect<void, NodeRuntimeError> =>
  appendExclude(fileSystem, gitCommonDirectory, sessionId).pipe(
    Effect.mapError((error) =>
      error instanceof NodeRuntimeError
        ? error
        : notWritten("the repository's info/exclude cannot be updated."),
    ),
  );

/**
 * Writes the Skill at its worktree path without following a link: the same
 * bytes stay, and a fresh copy replaces anything else a worker left there.
 */
export const writeSkill = Effect.fn("SessionWorktree.writeWorkerSkill")(
  function* (fileSystem: FileSystem.FileSystem, worktreeRoot: string) {
    yield* makeRealFolders(worktreeRoot, WORKER_SKILL_WORKTREE_PATH).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );
    const target = join(worktreeRoot, WORKER_SKILL_WORKTREE_PATH);
    const kind = yield* pathKind(target);
    if (kind === "file") {
      const existing = yield* readRegularFile(target, 64 * 1024);
      if (Option.isSome(existing) && sameBytes(existing.value, skillBytes))
        return;
    }
    if (kind === "file" || kind === "symlink")
      yield* fileSystem
        .remove(target)
        .pipe(Effect.mapError(() => notWritten("an old copy stays.")));
    else if (kind !== "missing")
      return yield* Effect.fail(notWritten("its path is not a file."));
    yield* writeNewFile(target, skillBytes, SKILL_FILE_MODE);
  },
);

/** Where Codex reads a project's Skills, relative to the worktree root. */
export const SYNCED_SKILLS_FOLDER = ".agents/skills";

/**
 * The `.gitignore` in each synced Skill's worktree folder: Git ignores the
 * folder in this worktree alone, so neither the repository's shared
 * `info/exclude` nor the person's own checkout changes. Its exact text also
 * marks the folder as Maia's, to replace or remove on a later launch.
 */
export const syncedIgnore = new TextEncoder().encode(
  "# Maia: a synced Skill of this Session, kept out of Git\n*\n",
);

export const skipped = (
  skill: SessionSkill,
  reason: SkippedSessionSkill["reason"],
  why: string,
) =>
  Effect.logWarning(
    `Synced Skill ${skill.name} of set ${skill.key} stays out of the worktree: ${why}`,
  ).pipe(Effect.as({ key: skill.key, name: skill.name, reason }));

/** True when the folder holds Maia's marker: a folder Maia wrote. */
export const isMaiaFolder = (root: string, folder: string) =>
  readRegularFile(join(root, folder, ".gitignore"), 1024).pipe(
    Effect.map(
      (bytes) => Option.isSome(bytes) && sameBytes(bytes.value, syncedIgnore),
    ),
    Effect.catch(() => Effect.succeed(false)),
  );

/** The Skill with the description its SKILL.md gives, when it gives one. */
export const described = (
  skill: SessionSkill,
  files: readonly SessionSkillFile[],
): SessionSkill => {
  const manifest = files.find((file) => file.path === "SKILL.md");
  const description =
    manifest === undefined ? undefined : skillDescriptionOf(manifest.bytes);
  return description === undefined ? skill : { ...skill, description };
};

export const isDelivered = (
  outcome: SessionSkill | SkippedSessionSkill,
): outcome is SessionSkill => !("reason" in outcome);

export const isSkipped = (
  outcome: SessionSkill | SkippedSessionSkill,
): outcome is SkippedSessionSkill => "reason" in outcome;
