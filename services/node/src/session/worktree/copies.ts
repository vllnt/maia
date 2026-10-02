import { join } from "node:path";

import { Effect, FileSystem, Option } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  MAIA_WORKER_SKILL,
  WORKER_SKILL_EXCLUDE_PATTERN,
  WORKER_SKILL_WORKTREE_PATH,
} from "../../worker-skill/index.js";
import type { InjectedSkill, SessionWorktreeRecord } from "../storage/index.js";

import {
  gitFor,
  requireLiveWorktree,
  type SessionWorktreeServiceInput,
} from "./context.js";
import { pathKind, readRegularFile, writeNewFile } from "./files.js";
import { isIgnoredPath, type SessionGit } from "./git.js";
import { sessionWorktreePolicy } from "./policy.js";

const COPIED_FILE_MODE = 0o600;

const invalidCopy = (path: string, reason: string): NodeRuntimeError =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The Project cannot copy ${path} into the worktree: ${reason}`,
  );

/** The folders on the way to a file, outermost first, as absolute paths. */
const parentFolders = (root: string, path: string): readonly string[] => {
  const segments = path.split("/").slice(0, -1);
  return segments.map((_, index) =>
    join(root, ...segments.slice(0, index + 1)),
  );
};

/** Every folder on the way is a real folder, never a symlink. */
const requireRealFolders = (
  root: string,
  path: string,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.forEach(
    parentFolders(root, path),
    (folder) =>
      pathKind(folder).pipe(
        Effect.filterOrFail(
          (kind) => kind === "directory",
          () => invalidCopy(path, "a folder on its path is missing or a link."),
        ),
      ),
    { discard: true },
  );

const makeRealFolder = (
  fileSystem: FileSystem.FileSystem,
  path: string,
  folder: string,
): Effect.Effect<void, NodeRuntimeError> =>
  pathKind(folder).pipe(
    Effect.flatMap((kind) => {
      if (kind === "directory") return Effect.void;
      return kind === "missing"
        ? fileSystem
            .makeDirectory(folder, { mode: 0o755 })
            .pipe(
              Effect.mapError(() =>
                invalidCopy(path, "a folder cannot be created."),
              ),
            )
        : Effect.fail(
            invalidCopy(
              path,
              "a folder on its worktree path is a link or file.",
            ),
          );
    }),
  );

/** Creates the missing folders inside the worktree; an existing link fails. */
const makeRealFolders = (
  root: string,
  path: string,
): Effect.Effect<void, NodeRuntimeError, FileSystem.FileSystem> =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fileSystem) =>
      Effect.forEach(
        parentFolders(root, path),
        (folder) => makeRealFolder(fileSystem, path, folder),
        { discard: true },
      ),
    ),
  );

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  left.byteLength === right.byteLength &&
  left.every((byte, index) => byte === right[index]);

/** The source bytes of one listed file, checked against the policy. */
const readSource = Effect.fn("SessionWorktree.readCopySource")(function* (
  git: SessionGit,
  canonicalRoot: string,
  path: string,
) {
  yield* requireRealFolders(canonicalRoot, path);
  if (!(yield* isIgnoredPath(git, canonicalRoot, path)))
    return yield* Effect.fail(
      invalidCopy(path, "Git does not ignore it in the canonical checkout."),
    );
  const bytes = yield* readRegularFile(
    join(canonicalRoot, path),
    sessionWorktreePolicy.maximumCopyBytes,
  ).pipe(
    Effect.mapError(() =>
      invalidCopy(path, "it is not a regular file of up to 1 MiB."),
    ),
  );
  return Option.isSome(bytes)
    ? bytes.value
    : yield* Effect.fail(invalidCopy(path, "it does not exist."));
});

/**
 * Reads every listed file before the worktree exists, so a bad list fails
 * without leaving a worktree behind.
 */
export const readCopySources = Effect.fn("SessionWorktree.readCopySources")(
  function* (git: SessionGit, canonicalRoot: string, paths: readonly string[]) {
    const sources = yield* Effect.forEach(paths, (path) =>
      readSource(git, canonicalRoot, path).pipe(
        Effect.map((bytes) => ({ bytes, path })),
      ),
    );
    const total = sources.reduce(
      (sum, source) => sum + source.bytes.byteLength,
      0,
    );
    return total <= sessionWorktreePolicy.maximumCopyTotalBytes
      ? sources
      : yield* Effect.fail(
          makeNodeRuntimeError(
            "configuration_invalid",
            "The Project's copied files exceed 8 MiB together.",
          ),
        );
  },
);

/**
 * Writes one copied file into the new worktree without following a link; a
 * retry that finds the same bytes already there succeeds.
 */
const writeCopy = Effect.fn("SessionWorktree.writeCopy")(function* (
  worktreeRoot: string,
  source: { readonly bytes: Uint8Array; readonly path: string },
) {
  yield* makeRealFolders(worktreeRoot, source.path);
  const target = join(worktreeRoot, source.path);
  const kind = yield* pathKind(target);
  if (kind === "missing")
    return yield* writeNewFile(target, source.bytes, COPIED_FILE_MODE);
  const existing =
    kind === "file"
      ? yield* readRegularFile(target, sessionWorktreePolicy.maximumCopyBytes)
      : Option.none();
  if (Option.isSome(existing) && sameBytes(existing.value, source.bytes))
    return;
  return yield* Effect.fail(
    invalidCopy(source.path, "the worktree already has something else there."),
  );
});

export const writeCopies = (
  worktreeRoot: string,
  sources: readonly { readonly bytes: Uint8Array; readonly path: string }[],
): Effect.Effect<void, NodeRuntimeError, FileSystem.FileSystem> =>
  Effect.forEach(sources, (source) => writeCopy(worktreeRoot, source), {
    discard: true,
  });

const SKILL_FILE_MODE = 0o644;
const skillBytes = new TextEncoder().encode(MAIA_WORKER_SKILL.markdown);

const notWritten = (reason: string): NodeRuntimeError =>
  makeNodeRuntimeError(
    "path_invalid",
    `The maia-worker Skill was not injected: ${reason}`,
  );

/**
 * Adds the Skill folder to the repository's `info/exclude`, which Git reads
 * for every worktree of the repository, once; Git metadata is the Node's,
 * never a worker's.
 */
const appendExclude = Effect.fn("SessionWorktree.excludeWorkerSkill")(
  function* (fileSystem: FileSystem.FileSystem, gitCommonDirectory: string) {
    const directory = join(gitCommonDirectory, "info");
    const path = join(directory, "exclude");
    const current = yield* fileSystem
      .readFileString(path)
      .pipe(Effect.catch(() => Effect.succeed("")));
    if (current.split("\n").includes(WORKER_SKILL_EXCLUDE_PATTERN)) return;
    const separator = current === "" || current.endsWith("\n") ? "" : "\n";
    yield* fileSystem.makeDirectory(directory, { recursive: true });
    yield* fileSystem.writeFileString(
      path,
      `${current}${separator}# Maia: the worker Skill of coding Sessions\n${WORKER_SKILL_EXCLUDE_PATTERN}\n`,
    );
  },
);

const ensureExcluded = (
  fileSystem: FileSystem.FileSystem,
  gitCommonDirectory: string,
): Effect.Effect<void, NodeRuntimeError> =>
  appendExclude(fileSystem, gitCommonDirectory).pipe(
    Effect.mapError(() => notWritten("the repository's info/exclude.")),
  );

/**
 * Writes the Skill at its worktree path without following a link: the same
 * bytes stay, and a fresh copy replaces anything else a worker left there.
 */
const writeSkill = Effect.fn("SessionWorktree.writeWorkerSkill")(function* (
  fileSystem: FileSystem.FileSystem,
  worktreeRoot: string,
) {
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
});

const inject = Effect.fn("SessionWorktree.injectWorkerSkill")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  const worktree = yield* requireLiveWorktree(input, record.workspaceId);
  yield* ensureExcluded(input.fileSystem, worktree.gitCommonDirectory);
  const git = gitFor(
    input,
    { workspaceId: record.workspaceId },
    worktree.gitDirectory,
  );
  if (
    !(yield* isIgnoredPath(git, worktree.rootPath, WORKER_SKILL_WORKTREE_PATH))
  )
    return yield* Effect.fail(
      notWritten("the repository tracks or re-includes its path."),
    );
  yield* writeSkill(input.fileSystem, worktree.rootPath);
  return [
    { digest: MAIA_WORKER_SKILL.digest, name: MAIA_WORKER_SKILL.name },
  ] satisfies readonly InjectedSkill[];
});

/**
 * Puts the `maia-worker` Skill in a coding Session's worktree before each
 * launch, where Codex, Pi and Cursor read project Skills, kept out of Git.
 * A Project that turned worker Skills off gets none. When the Node cannot
 * write the Skill without following a link or touching a tracked file, the
 * launch goes on without it and the Node logs a warning.
 */
export const injectWorkerSkills = (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
): Effect.Effect<readonly InjectedSkill[]> =>
  record.skills === undefined
    ? Effect.succeed([])
    : inject(input, record).pipe(
        Effect.catch((error) =>
          Effect.logWarning(error.message).pipe(Effect.as([])),
        ),
      );
