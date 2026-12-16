import { join } from "node:path";

import {
  MAX_SESSION_DIFF_FILES,
  MAX_SESSION_DIFF_PATCH_BYTES,
  type SessionDiffParameters,
  type SessionDiffResult,
  sessionDiffResultSchema,
  type SessionGitStatusParameters,
  sessionGitStatusResultSchema,
  type WorkspaceBranchesListParameters,
  type WorkspaceCodeHostShowParameters,
} from "@maiaos/protocol";
import { Clock, Effect, Option } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { SessionWorktreeRecord } from "../storage/index.js";

import {
  BRANCH_PREFIXES,
  branchPage,
  detectCodeHost,
  parseBranchReferences,
  parseRemoteUrls,
} from "./checkout/index.js";
import type {
  CheckpointAccess,
  CheckpointWorktree,
} from "./checkpoint/index.js";
import {
  checkoutOf,
  gitFor,
  requireLiveWorktree,
  requireRecord,
  type SessionWorktreeServiceInput,
} from "./context.js";
import { excludedFromGit } from "./copies.js";
import {
  countAgainstBase,
  type DiffFile,
  diffFiles,
  diffPatch,
  type DiffSource,
  exitCode,
  listBranchReferences,
  remoteUrls,
  requireSessionBranch,
  runGit,
  statusSnapshot,
} from "./git.js";
import { sessionWorktreePolicy } from "./policy.js";
import {
  readWorktreeTree,
  type ShipWorktree,
  type ShipWorktreeAccess,
} from "./ship-git.js";

/**
 * Starts the private index from the worktree's own, so Git rehashes the
 * changed files and no others; without one it reads the head instead. The
 * copy keeps the index's modification time, read first: Git rehashes an
 * entry as new as its index, and a newer copy would hide a same-size edit.
 */
const seedIndex = (
  input: SessionWorktreeServiceInput,
  gitDirectory: string,
  indexFile: string,
): Effect.Effect<boolean> => {
  const source = join(gitDirectory, "index");
  return input.fileSystem.stat(source).pipe(
    Effect.andThen(({ mtime }) => Effect.fromOption(mtime)),
    Effect.tap(() => input.fileSystem.copyFile(source, indexFile)),
    Effect.andThen((time) => input.fileSystem.utimes(indexFile, time, time)),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
};

/** An active worktree's live source, untracked files included. */
const liveSource = Effect.fn("SessionWorktree.liveDiffSource")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
  indexFolder: string,
) {
  const worktree = yield* requireLiveWorktree(input, record.workspaceId);
  const git = gitFor(
    input,
    { workspaceId: record.workspaceId },
    worktree.gitDirectory,
  );
  const indexFile = join(indexFolder, "index");
  return {
    baseRevision: record.baseRevision,
    excluded: yield* excludedFromGit(git, worktree.rootPath, record),
    gitDirectory: worktree.gitDirectory,
    indexFile,
    indexSeeded: yield* seedIndex(input, worktree.gitDirectory, indexFile),
    kind: "worktree",
    rootPath: worktree.rootPath,
  } satisfies DiffSource;
});

/**
 * An active worktree diffs live, untracked files included, through a private
 * index; an archived one diffs its branch snapshot against the base.
 */
const diffSource = Effect.fn("SessionWorktree.diffSource")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
  indexFolder: string,
) {
  if (record.state === "active")
    return yield* liveSource(input, record, indexFolder);
  const source = yield* input.database.sessionWorktrees.readSource(
    record.sourceWorkspaceId,
  );
  return {
    baseRevision: record.baseRevision,
    branchRevision: record.branchRevision ?? record.baseRevision,
    kind: "commits",
    rootPath: source.rootPath,
  } satisfies DiffSource;
});

const utf8 = new TextEncoder();

/** Cuts a patch to the protocol bound at a line break, never inside a character. */
export const boundedPatch = (
  patch: Option.Option<string>,
): Pick<SessionDiffResult, "patch" | "patchTruncated"> => {
  if (Option.isNone(patch)) return { patch: "", patchTruncated: true };
  const bytes = utf8.encode(patch.value);
  if (bytes.byteLength <= MAX_SESSION_DIFF_PATCH_BYTES)
    return { patch: patch.value };
  const text = new TextDecoder().decode(
    bytes.slice(0, MAX_SESSION_DIFF_PATCH_BYTES),
  );
  const lastLine = text.lastIndexOf("\n");
  return {
    patch: lastLine < 0 ? "" : text.slice(0, lastLine + 1),
    patchTruncated: true,
  };
};

/** A Node-private folder for the diff index, removed with its scope. */
const privateIndexFolder = (input: SessionWorktreeServiceInput) => {
  const parent = join(input.nodePrivateRoot, "session-worktrees");
  return input.fileSystem
    .makeDirectory(parent, { mode: 0o700, recursive: true })
    .pipe(
      Effect.andThen(
        input.fileSystem.makeTempDirectoryScoped({
          directory: parent,
          prefix: "diff-",
        }),
      ),
      Effect.mapError(() =>
        makeNodeRuntimeError(
          "path_invalid",
          "The diff index folder cannot be created.",
        ),
      ),
    );
};

const total = (
  files: readonly DiffFile[],
  key: "deletions" | "insertions",
): number => files.reduce((sum, file) => sum + (file[key] ?? 0), 0);

const diffResult = (
  record: SessionWorktreeRecord,
  files: readonly DiffFile[],
  patch: Pick<SessionDiffResult, "patch" | "patchTruncated">,
): SessionDiffResult =>
  sessionDiffResultSchema.parse({
    baseRevision: record.baseRevision,
    branch: record.branch,
    deletions: total(files, "deletions"),
    files: files.slice(0, MAX_SESSION_DIFF_FILES),
    insertions: total(files, "insertions"),
    method: "session.diff",
    ...patch,
    sessionId: record.sessionId,
    totalFiles: files.length,
  });

/** What a coding Session changed against its base revision. */
export const diffSessionWorktree = Effect.fn("SessionWorktree.diff")(function* (
  input: SessionWorktreeServiceInput,
  parameters: SessionDiffParameters,
) {
  const record = yield* requireRecord(input, parameters.sessionId);
  const indexFolder = yield* privateIndexFolder(input);
  const source = yield* diffSource(input, record, indexFolder);
  const git = gitFor(input, { workspaceId: record.workspaceId });
  const files = yield* diffFiles(git, source);
  if (parameters.stat === true) return diffResult(record, files, {});
  const patch = yield* diffPatch(
    git,
    source,
    sessionWorktreePolicy.maximumPatchReadBytes,
  );
  return diffResult(record, files, boundedPatch(patch));
}, Effect.scoped);

/**
 * A coding Session's worktree as Git sees it now: the inspector's status
 * (branch, head, changed entries, upstream counts as of the last fetch) and
 * the commits ahead of and behind what its base ref names now. It reads the
 * live worktree and writes nothing; it refuses a Session without one.
 */
export const sessionGitStatus = Effect.fn("SessionWorktree.gitStatus")(
  function* (
    input: SessionWorktreeServiceInput,
    parameters: SessionGitStatusParameters,
  ) {
    const { baseRef, sessionId, workspaceId } = yield* requireRecord(
      input,
      parameters.sessionId,
    );
    const { gitDirectory, rootPath } = yield* requireLiveWorktree(
      input,
      workspaceId,
    );
    const git = gitFor(input, { workspaceId }, gitDirectory);
    const { branch, upstream, ...snapshot } = yield* statusSnapshot(
      git,
      rootPath,
    );
    const base = yield* countAgainstBase(git, rootPath, baseRef);
    return sessionGitStatusResultSchema.parse({
      ...Option.getOrUndefined(base),
      baseRef,
      ...(branch === "" ? {} : { branch }),
      ...snapshot,
      method: "session.git.status",
      observedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
      sessionId,
      ...(upstream === undefined ? {} : { upstream }),
    });
  },
);

const readBranches = (
  input: SessionWorktreeServiceInput,
  workspaceId: string,
  prefixes: readonly string[],
) =>
  checkoutOf(input, workspaceId).pipe(
    Effect.flatMap(({ git, rootPath }) =>
      listBranchReferences(git, {
        maximumOutputBytes: sessionWorktreePolicy.maximumBranchListBytes,
        prefixes,
        rootPath,
      }),
    ),
    Effect.map(parseBranchReferences),
  );

/** The branches of a Workspace's checkout, local then remote-tracking, read without a fetch. */
export const listWorkspaceBranches = (
  input: SessionWorktreeServiceInput,
  { workspaceId, ...page }: WorkspaceBranchesListParameters,
) =>
  readBranches(
    input,
    workspaceId,
    page.kind === "local" || page.kind === "remote"
      ? [BRANCH_PREFIXES[page.kind]]
      : [BRANCH_PREFIXES.local, BRANCH_PREFIXES.remote],
  ).pipe(Effect.map((branches) => branchPage(branches, page)));

/** Which code host a Workspace's repository uses, from its checkout's remotes, without the network. */
export const showWorkspaceCodeHost = Effect.fn("SessionWorktree.codeHost")(
  function* (
    input: SessionWorktreeServiceInput,
    { workspaceId }: WorkspaceCodeHostShowParameters,
  ) {
    const { git, rootPath } = yield* checkoutOf(input, workspaceId);
    const upstreamRemote = parseBranchReferences(
      yield* listBranchReferences(git, {
        maximumOutputBytes: sessionWorktreePolicy.maximumBranchListBytes,
        prefixes: [BRANCH_PREFIXES.local],
        rootPath,
      }),
    ).find(({ current }) => current)?.upstreamRemote;
    return detectCodeHost({
      remotes: parseRemoteUrls(yield* remoteUrls(git, rootPath)),
      ...(upstreamRemote === undefined ? {} : { upstreamRemote }),
      workspaceId,
    });
  },
);

/** The refusal for an archived Session, naming what it blocks. */
const archived = (blocked: string) => () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The Session's worktree is archived; restore the Session before ${blocked}.`,
  );

/** An active coding Session's live worktree, on its own branch, as a ship reads it. */
const liveShipWorktree = Effect.fn("SessionShip.liveWorktree")(function* (
  input: SessionWorktreeServiceInput,
  sessionId: string,
  refused: () => NodeRuntimeError = archived("shipping it"),
) {
  const record = yield* requireRecord(input, sessionId);
  if (record.state !== "active") return yield* Effect.fail(refused());
  const worktree = yield* requireLiveWorktree(input, record.workspaceId);
  const git = gitFor(
    input,
    { workspaceId: record.workspaceId },
    worktree.gitDirectory,
  );
  yield* requireSessionBranch(git, {
    branch: record.branch,
    rootPath: worktree.rootPath,
  });
  return {
    branch: record.branch,
    excluded: excludedFromGit(git, worktree.rootPath, record),
    git,
    gitDirectory: worktree.gitDirectory,
    rootPath: worktree.rootPath,
    workspaceId: record.workspaceId,
  } satisfies ShipWorktree;
});

/** A ship's view of the Session worktree service: its live worktree and a private index file. */
export const shipWorktreeAccess = (
  input: SessionWorktreeServiceInput,
): ShipWorktreeAccess => ({
  index: () =>
    privateIndexFolder(input).pipe(
      Effect.map((folder) => join(folder, "index")),
    ),
  live: (sessionId) => liveShipWorktree(input, sessionId),
});

/** Checkpoints' view of a Session worktree: Git there, a private index and the tree a commit would hold. */
const checkpointWorktree = (
  input: SessionWorktreeServiceInput,
  live: ShipWorktree,
): CheckpointWorktree => {
  const access = shipWorktreeAccess(input);
  return {
    git: (arguments_, indexFile) =>
      runGit(live.git, {
        args: arguments_,
        ...(indexFile === undefined ? {} : { indexFile }),
        rootPath: live.rootPath,
      }).pipe(
        Effect.map((result) => ({
          exitCode: exitCode(result),
          stdout: result.stdout,
        })),
      ),
    index: access.index(),
    snapshot: readWorktreeTree(access, live),
  };
};

/** An active coding Session's worktree on its own branch, as checkpoints use it. */
export const checkpointAccess = (
  input: SessionWorktreeServiceInput,
): CheckpointAccess => ({
  live: (sessionId) =>
    liveShipWorktree(input, sessionId, archived("using its checkpoints")).pipe(
      Effect.map((live) => checkpointWorktree(input, live)),
    ),
});

/** An archived Session's worktree, still on disk right before its removal. */
export const archivedCheckpointWorktree = Effect.fn(
  "SessionWorktree.archivedCheckpoints",
)(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  const worktree = yield* requireLiveWorktree(input, record.workspaceId);
  const git = gitFor(
    input,
    { workspaceId: record.workspaceId },
    worktree.gitDirectory,
  );
  return checkpointWorktree(input, {
    branch: record.branch,
    excluded: excludedFromGit(git, worktree.rootPath, record),
    git,
    gitDirectory: worktree.gitDirectory,
    rootPath: worktree.rootPath,
    workspaceId: record.workspaceId,
  });
});
