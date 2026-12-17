import { basename, dirname, join } from "node:path";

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
import {
  type CheckpointAccess,
  checkpointStorePath,
  checkpointStoreReady,
  type CheckpointWorktree,
  inBatches,
  prepareCheckpointStore,
  promoteObjects,
  type TreeFile,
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
  entrySize,
  filePermissions,
  pathKind,
  sameEntry,
} from "./files/index.js";
import {
  countAgainstBase,
  type DiffFile,
  diffFiles,
  diffPatch,
  type DiffSource,
  exitCode,
  listBranchReferences,
  remoteUrls,
  requireGit,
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

/** A Node-private scratch folder, such as for the diff index, removed with its scope. */
const privateIndexFolder = (
  input: SessionWorktreeServiceInput,
  prefix = "diff-",
) => {
  const parent = join(input.nodePrivateRoot, "session-worktrees");
  return input.fileSystem
    .makeDirectory(parent, { mode: 0o700, recursive: true })
    .pipe(
      Effect.andThen(
        input.fileSystem.makeTempDirectoryScoped({
          directory: parent,
          prefix,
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

/** Git's answer as checkpoints read it: its exit code and what it printed. */
const answered = (result: Effect.Success<ReturnType<typeof runGit>>) => ({
  exitCode: exitCode(result),
  stdout: result.stdout,
});

/** The bytes of these worktree paths on disk, counted up to past the ceiling; any read failure fails. */
const bytesOf = (rootPath: string, paths: readonly string[]) => {
  const ceiling = sessionWorktreePolicy.maximumCheckpointBytes;
  return Effect.reduce(
    new Set(paths),
    () => 0,
    (total, path) =>
      total > ceiling
        ? Effect.succeed(total)
        : entrySize(join(rootPath, path)).pipe(
            Effect.map((size) => total + size),
          ),
  );
};

/** The most paths one Git command line names. */
const BATCH = 500;

/** The files whose raw bytes on disk, with no filter, are not their tree object. */
const rehashed = (live: ShipWorktree, files: readonly TreeFile[]) =>
  Effect.forEach(inBatches(files, BATCH), (batch) =>
    requireGit(
      live.git,
      {
        args: [
          "hash-object",
          "--no-filters",
          "--",
          ...batch.map(({ path }) => path),
        ],
        rootPath: live.rootPath,
      },
      "Git could not read the worktree's files.",
    ).pipe(
      Effect.map((output) => {
        const objects = output.split("\n");
        return batch.filter(({ oid }, at) => objects[at] !== oid);
      }),
    ),
  ).pipe(Effect.map((batches) => batches.flat()));

/**
 * The permission bits of a new file made with every bit asked for, as Git
 * makes an executable one it checks out: what the process's umask lets
 * through. A probe file in a private scratch folder reads them.
 */
const newFilePermissions = (input: SessionWorktreeServiceInput) =>
  privateIndexFolder(input, "mode-").pipe(
    Effect.flatMap((folder) => {
      const probe = join(folder, "probe");
      return input.fileSystem
        .writeFileString(probe, "", { mode: 0o777 })
        .pipe(Effect.andThen(input.fileSystem.stat(probe)));
    }),
    Effect.map(({ mode }) => mode & 0o777),
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "path_invalid",
        "The Node cannot read the permissions it gives new files.",
      ),
    ),
  );

/** The files whose permission bits on disk are not the ones Git gives a file of their tree mode, given those of a new executable file. */
const otherPermissions = (
  live: ShipWorktree,
  files: readonly TreeFile[],
  executable: number,
) =>
  Effect.forEach(files, ({ mode, path }) =>
    filePermissions(join(live.rootPath, path)).pipe(
      Effect.map((bits) =>
        Option.getOrUndefined(bits) ===
        (mode === "100755" ? executable : executable & 0o666)
          ? []
          : [path],
      ),
    ),
  ).pipe(Effect.map((paths) => paths.flat()));

/**
 * The files whose bytes or permissions on disk differ from what checking out
 * their tree entry writes back, so Git would not restore them as they are.
 */
const inexactFiles = Effect.fn("SessionCheckpoint.inexact")(function* (
  input: SessionWorktreeServiceInput,
  live: ShipWorktree,
  files: readonly TreeFile[],
) {
  const executable = yield* newFilePermissions(input);
  const unlike = new Set([
    ...(yield* rehashed(live, files)).map(({ path }) => path),
    ...(yield* otherPermissions(live, files, executable)),
  ]);
  return files.flatMap(({ path }) => (unlike.has(path) ? [path] : []));
}, Effect.scoped);

/** Whether the folder of a path lists its name with this spelling. */
const listedAs = (input: SessionWorktreeServiceInput, path: string) =>
  input.fileSystem.readDirectory(dirname(path)).pipe(
    Effect.map((names) => names.includes(basename(path))),
    Effect.orElseSucceed(() => false),
  );

/**
 * Whether two paths are two spellings of one entry, as on a case-insensitive
 * disk: they name one entry, and their folders do not list both names, as
 * they do for two hard links.
 */
const sameSpelled = (
  input: SessionWorktreeServiceInput,
  left: string,
  right: string,
) =>
  sameEntry(left, right).pipe(
    Effect.flatMap((same) =>
      same
        ? Effect.all([listedAs(input, left), listedAs(input, right)]).pipe(
            Effect.map(([one, two]) => !(one && two)),
          )
        : Effect.succeed(false),
    ),
  );

/** What checkpoints read of a worktree's files on disk, and whether its folder is still the one the Node registered. */
const diskView = (input: SessionWorktreeServiceInput, live: ShipWorktree) =>
  ({
    bytesOf: (paths) => bytesOf(live.rootPath, paths),
    inexact: (files) => inexactFiles(input, live, files),
    pathKind: (path) => pathKind(join(live.rootPath, path)),
    sameEntry: (left, right) =>
      sameSpelled(input, join(live.rootPath, left), join(live.rootPath, right)),
    unmoved: requireLiveWorktree(input, live.workspaceId).pipe(Effect.asVoid),
  }) satisfies Pick<
    CheckpointWorktree,
    "bytesOf" | "inexact" | "pathKind" | "sameEntry" | "unmoved"
  >;

/** The folder of the Project's own objects, which a checkpoint store borrows. */
const projectObjectsOf = (live: ShipWorktree) =>
  requireGit(
    live.git,
    {
      args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      rootPath: live.rootPath,
    },
    "Git could not find the Project's repository.",
  ).pipe(Effect.map((common) => join(common.trim(), "objects")));

/** The Session's checkpoint store: made once, borrowing the Project's objects, then Git in it, where the refs live. */
const checkpointStore = (
  input: SessionWorktreeServiceInput,
  live: ShipWorktree,
  sessionId: string,
) => {
  const store = checkpointStorePath(input.nodePrivateRoot, sessionId);
  const plain = gitFor(input, { workspaceId: live.workspaceId });
  return {
    objects: join(store, "objects"),
    prepare: prepareCheckpointStore(
      input.fileSystem,
      {
        init: requireGit(
          plain,
          { args: ["init", "--bare", "--quiet", store], rootPath: store },
          "Git could not make the Session's checkpoint store.",
        ),
        projectObjects: projectObjectsOf(live),
      },
      store,
    ),
    refs: (arguments_: readonly string[]) =>
      runGit(
        { ...plain, gitDirectory: store },
        { args: arguments_, rootPath: store },
      ).pipe(Effect.map(answered)),
    stored: checkpointStoreReady(input.fileSystem, store),
  };
};

/**
 * A scratch object folder, removed with its scope, that borrows the
 * Project's objects and, once the store exists, the store's.
 */
const scratchObjects = Effect.fn("SessionCheckpoint.scratchObjects")(function* (
  input: SessionWorktreeServiceInput,
  live: ShipWorktree,
  objects: string,
) {
  const stored = yield* input.fileSystem
    .exists(objects)
    .pipe(Effect.orElseSucceed(() => false));
  const borrowed = [
    ...(stored ? [objects] : []),
    yield* projectObjectsOf(live),
  ];
  const folder = yield* privateIndexFolder(input, "objects-");
  yield* input.fileSystem.makeDirectory(join(folder, "info")).pipe(
    Effect.andThen(
      input.fileSystem.writeFileString(
        join(folder, "info", "alternates"),
        borrowed.map((path) => `${path}\n`).join(""),
      ),
    ),
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "path_invalid",
        "The scratch object folder cannot be written.",
      ),
    ),
  );
  return folder;
});

/** Git in the worktree, against a given index file; new objects go where `git` says. */
const gitIn =
  (live: ShipWorktree) => (arguments_: readonly string[], indexFile?: string) =>
    runGit(live.git, {
      args: arguments_,
      ...(indexFile === undefined ? {} : { indexFile }),
      rootPath: live.rootPath,
    }).pipe(Effect.map(answered));

/** Which Session's checkpoints, and the scratch folder new objects go to instead of its store. */
type CheckpointPlace = {
  readonly scratch?: string;
  readonly sessionId: string;
};

/**
 * Checkpoints' view of a Session worktree: Git there, whose new objects go to
 * the Session's private store, or to the place's scratch folder, the store
 * itself, a private index and the tree a commit would hold.
 */
const checkpointWorktree = (
  input: SessionWorktreeServiceInput,
  live: ShipWorktree,
  place: CheckpointPlace,
): CheckpointWorktree => {
  const access = shipWorktreeAccess(input);
  const { objects, ...store } = checkpointStore(input, live, place.sessionId);
  const into = place.scratch ?? objects;
  const stored = { ...live, git: { ...live.git, objectDirectory: into } };
  return {
    ...store,
    apart: scratchObjects(input, live, objects).pipe(
      Effect.map((scratch) =>
        checkpointWorktree(input, live, { ...place, scratch }),
      ),
    ),
    ...diskView(input, live),
    git: gitIn(stored),
    index: access.index(),
    keep:
      place.scratch === undefined
        ? Effect.void
        : promoteObjects(input.fileSystem, place.scratch, objects),
    snapshot: readWorktreeTree(access, stored),
  };
};

/** An active coding Session's worktree on its own branch, as checkpoints use it. */
export const checkpointAccess = (
  input: SessionWorktreeServiceInput,
): CheckpointAccess => ({
  live: (sessionId) =>
    liveShipWorktree(input, sessionId, archived("using its checkpoints")).pipe(
      Effect.map((live) => checkpointWorktree(input, live, { sessionId })),
    ),
  maximumBytes: sessionWorktreePolicy.maximumCheckpointBytes,
});
