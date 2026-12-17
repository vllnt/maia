import {
  MAX_REWIND_PREVIEW_FILES,
  SESSION_CHECKPOINTS_KEPT,
  type SessionCheckpointListResult,
  type SessionCheckpointRewindPreviewResult,
} from "@maiaos/protocol";
import { Effect, type Scope, Semaphore } from "effect";

import { hash } from "../../../canonical-json/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

type Checkpoint = SessionCheckpointListResult["checkpoints"][number];
type Change = SessionCheckpointRewindPreviewResult["changes"][number];
type Failing<TValue> = Effect.Effect<TValue, NodeRuntimeError>;

/** Git's answer: its exit code, none when a signal ended it, and what it printed. */
export type CheckpointGitAnswer = {
  readonly exitCode?: number;
  readonly stdout: string;
};

/**
 * A coding Session's live worktree as checkpoints use it. The worktree
 * service builds it, so this module imports none of the service's files.
 * Checkpoints live in a Node-private store outside the Project's repository
 * that borrows the Project's objects: Git in the worktree writes its new
 * objects there, and the checkpoint refs live there.
 */
export type CheckpointWorktree = {
  /** This view, but Git writes new objects to a scratch folder removed when the caller's scope closes, so the store gets none. */
  readonly apart: Effect.Effect<
    CheckpointWorktree,
    NodeRuntimeError,
    Scope.Scope
  >;
  /** Runs Git in the worktree, against `indexFile` when given; new objects go to the store. */
  readonly git: (
    arguments_: readonly string[],
    indexFile?: string,
  ) => Failing<CheckpointGitAnswer>;
  /** A private index file, removed when the caller's scope closes. */
  readonly index: Effect.Effect<string, NodeRuntimeError, Scope.Scope>;
  /** What a worktree path names on disk, without following a link. */
  readonly pathKind: (
    path: string,
  ) => Effect.Effect<"directory" | "file" | "missing" | "other" | "symlink">;
  /** The bytes of the files a checkpoint would write, counted up to past the ceiling. */
  readonly pendingBytes: Failing<number>;
  /** Makes the store, once, before the Session's first checkpoint. */
  readonly prepare: Failing<void>;
  /** Runs Git in the store, where the checkpoint refs live. */
  readonly refs: (
    arguments_: readonly string[],
  ) => Failing<CheckpointGitAnswer>;
  /** Whether two worktree paths name one entry on disk; any error answers no. */
  readonly sameEntry: (left: string, right: string) => Effect.Effect<boolean>;
  /** HEAD, the tree a commit of the worktree would hold, and the paths that differ from HEAD. */
  readonly snapshot: Failing<{
    readonly head: string;
    readonly tree: string;
    readonly uncommitted: readonly string[];
  }>;
  /** Whether the store exists: none before the first checkpoint. */
  readonly stored: Effect.Effect<boolean>;
};

export type CheckpointAccess = {
  readonly live: (sessionId: string) => Failing<CheckpointWorktree>;
  /** A turn whose changed and untracked files hold more gets no checkpoint. */
  readonly maximumBytes: number;
};

/** What a checkpoint records: the turn that ended, or the rewind whose replaced files it keeps. */
type Label =
  | { readonly commandId: string; readonly kind: "rewind" }
  | { readonly kind: "turn"; readonly turnId: string };

/** A checkpoint with the command of the rewind that kept it. */
type Stored = Checkpoint & { readonly commandId?: string };

const ROOT = "refs/maia/checkpoints";

/** Who commits a checkpoint: Maia, unsigned, whatever the person's Git config says. */
const IDENTITY = [
  "-c",
  "user.name=Maia",
  "-c",
  "user.email=maia@localhost",
  "-c",
  "commit.gpgsign=false",
];

const subjectOf = (label: Label) =>
  label.kind === "turn" ? `turn ${label.turnId}` : `rewind ${label.commandId}`;

/** A Session's checkpoint refs; a digest keeps any Session ID a valid ref name. */
const prefixOf = (sessionId: string) =>
  `${ROOT}/${hash(sessionId).slice(0, 40)}/`;

const gitFailed = (message: string) =>
  makeNodeRuntimeError("repository_invalid", message);

type GitRequest = {
  readonly gitArguments: readonly string[];
  readonly indexFile?: string;
  readonly message: string;
};

const answer = (answered: Failing<CheckpointGitAnswer>, message: string) =>
  answered.pipe(
    Effect.flatMap((result) =>
      result.exitCode === 0
        ? Effect.succeed(result.stdout)
        : Effect.fail(gitFailed(message)),
    ),
  );

/** Git in the store, where the refs live. */
const requiredRef = (
  worktree: CheckpointWorktree,
  gitArguments: readonly string[],
  message: string,
) => answer(worktree.refs(gitArguments), message);

const required = (worktree: CheckpointWorktree, request: GitRequest) =>
  worktree
    .git(request.gitArguments, request.indexFile)
    .pipe(
      Effect.flatMap((answer) =>
        answer.exitCode === 0
          ? Effect.succeed(answer.stdout)
          : Effect.fail(gitFailed(request.message)),
      ),
    );

const parseLine = (line: string): readonly Stored[] => {
  const [id = "", revision = "", date = "", subject = ""] = line.split("\t");
  const [kind, value] = subject.split(" ");
  const created = Date.parse(date);
  if (
    !/^[1-9]\d{0,8}$/u.test(id) ||
    value === undefined ||
    Number.isNaN(created)
  )
    return [];
  const base = {
    createdAt: new Date(created).toISOString(),
    id,
    revision,
  };
  if (kind === "turn") return [{ ...base, kind, turnId: value }];
  return kind === "rewind" ? [{ ...base, commandId: value, kind }] : [];
};

/** The Session's checkpoints, oldest first; none before its store exists. */
const readStored = Effect.fn("SessionCheckpoint.readStored")(function* (
  worktree: CheckpointWorktree,
  sessionId: string,
) {
  if (!(yield* worktree.stored)) return [];
  const output = yield* requiredRef(
    worktree,
    [
      "for-each-ref",
      "--format=%(refname:lstrip=4)%09%(objectname)%09%(committerdate:iso-strict)%09%(contents:subject)",
      prefixOf(sessionId),
    ],
    "Git could not list the Session's checkpoints.",
  );
  return output
    .split("\n")
    .flatMap(parseLine)
    .toSorted((left, right) => Number(left.id) - Number(right.id));
});

/** The newest kept checkpoints: a crash between a commit and its trim leaves one more ref. */
const readKept = (worktree: CheckpointWorktree, sessionId: string) =>
  readStored(worktree, sessionId).pipe(
    Effect.map((stored) => stored.slice(-SESSION_CHECKPOINTS_KEPT)),
  );

const publicOf = ({ commandId: _, ...checkpoint }: Stored): Checkpoint =>
  checkpoint;

type Ref = Pick<Checkpoint, "id" | "revision">;

/** Deletes these checkpoint references, each as long as it names its commit. */
const drop = (
  worktree: CheckpointWorktree,
  sessionId: string,
  references: readonly Ref[],
) =>
  Effect.forEach(
    references,
    ({ id, revision }) =>
      requiredRef(
        worktree,
        ["update-ref", "-d", `${prefixOf(sessionId)}${id}`, revision],
        "Git could not drop a checkpoint.",
      ),
    { discard: true },
  );

/**
 * Drops the oldest checkpoints past the kept number, never `spare`, then the
 * objects of the store no checkpoint reaches any more.
 */
const trim = Effect.fn("SessionCheckpoint.trim")(function* (
  worktree: CheckpointWorktree,
  sessionId: string,
  spare?: string,
) {
  const stored = yield* readStored(worktree, sessionId);
  const past = stored.length - SESSION_CHECKPOINTS_KEPT;
  if (past <= 0) return;
  yield* drop(
    worktree,
    sessionId,
    stored.filter(({ id }) => id !== spare).slice(0, past),
  );
  yield* requiredRef(
    worktree,
    ["prune", "--expire=now"],
    "Git could not remove the files of the dropped checkpoints.",
  );
});

/** Commits `tree` on top of `head` under the Session's checkpoint `id`. */
const commitCheckpoint = Effect.fn("SessionCheckpoint.commit")(function* (
  worktree: CheckpointWorktree,
  ref: string,
  input: Record<"head" | "tree", string> & { readonly label: Label },
) {
  const message = "Git could not record the checkpoint.";
  const revision = (yield* required(worktree, {
    gitArguments: [
      ...IDENTITY,
      "commit-tree",
      input.tree,
      "-p",
      input.head,
      "-m",
      subjectOf(input.label),
    ],
    message,
  })).trim();
  yield* requiredRef(worktree, ["update-ref", ref, revision, ""], message);
  return revision;
});

/** Records `tree` on top of `head` under the Session's next checkpoint number; it drops none. */
const record = Effect.fn("SessionCheckpoint.record")(function* (
  worktree: CheckpointWorktree,
  sessionId: string,
  input: Record<"head" | "tree", string> & { readonly label: Label },
) {
  const stored = yield* readStored(worktree, sessionId);
  const id = String(Number(stored.at(-1)?.id ?? "0") + 1);
  const revision = yield* commitCheckpoint(
    worktree,
    `${prefixOf(sessionId)}${id}`,
    input,
  );
  return { id, revision };
});

/** Checkpoints the worktree's files after a turn ended, unless they pass the byte ceiling. */
export const checkpointTurn = Effect.fn("SessionCheckpoint.turn")(function* (
  access: CheckpointAccess,
  sessionId: string,
  turnId: string,
) {
  const worktree = yield* access.live(sessionId);
  const bytes = yield* worktree.pendingBytes;
  if (bytes > access.maximumBytes)
    return yield* Effect.logWarning(
      "maia.node.session_checkpoint_skipped",
      new Map<string, unknown>([
        ["bytes", bytes],
        ["maximumBytes", access.maximumBytes],
        ["sessionId", sessionId],
        ["turnId", turnId],
      ]),
    );
  yield* worktree.prepare;
  const { head, tree } = yield* worktree.snapshot;
  yield* record(worktree, sessionId, {
    head,
    label: { kind: "turn", turnId },
    tree,
  });
  yield* trim(worktree, sessionId);
});

export const listCheckpoints = (
  access: CheckpointAccess,
  sessionId: string,
): Failing<readonly Checkpoint[]> =>
  access.live(sessionId).pipe(
    Effect.flatMap((worktree) => readKept(worktree, sessionId)),
    Effect.map((stored) => stored.map(publicOf)),
  );

const noCheckpoint = (checkpointId: string) =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The Session has no checkpoint ${checkpointId}; list its checkpoints first.`,
  );

const findCheckpoint = (
  worktree: CheckpointWorktree,
  sessionId: string,
  checkpointId: string,
) =>
  readKept(worktree, sessionId).pipe(
    Effect.flatMap((stored) => {
      const found = stored.find(({ id }) => id === checkpointId);
      return found === undefined
        ? Effect.fail(noCheckpoint(checkpointId))
        : Effect.succeed(found);
    }),
  );

/** Git's status letter as the change a rewind makes to the worktree. */
const changeOf = (code: string): Change["change"] => {
  if (code.startsWith("A")) return "added";
  return code.startsWith("D") ? "deleted" : "modified";
};

/** The mode Git gives a nested repository or a submodule: a commit, not files. */
const GITLINK = "160000";

/** A change, and whether it replaces a nested repository, whose files no checkpoint holds. */
type RawChange = Change & { readonly nested: boolean };

/** The files that turn `from` into `to`, as `-z` raw pairs: `:modes revisions status` and the path. */
const parseChanges = (output: string): readonly RawChange[] => {
  const fields = output.split("\0");
  return Array.from({ length: Math.floor(fields.length / 2) }, (_, index) => ({
    meta: fields[index * 2] ?? "",
    path: fields[index * 2 + 1] ?? "",
  })).flatMap(({ meta, path }) => {
    const [source, target, ...rest] = meta.slice(1).split(" ");
    return path.length > 0
      ? [
          {
            change: changeOf(rest.at(-1) ?? ""),
            nested: source === GITLINK && target !== GITLINK,
            path,
          },
        ]
      : [];
  });
};

const changesBetween = (
  worktree: CheckpointWorktree,
  from: string,
  to: string,
) =>
  required(worktree, {
    gitArguments: ["diff-tree", "-r", "-z", "--no-renames", "--raw", from, to],
    message: "Git could not compare the worktree with the checkpoint.",
  }).pipe(Effect.map(parseChanges));

/** Each folder above a path, outermost first. */
const foldersAbove = (path: string): readonly string[] =>
  path
    .split("/")
    .slice(0, -1)
    .map((_, index, parts) => parts.slice(0, index + 1).join("/"));

/** The paths the rewind deletes, by their lower-case spelling. */
type Deleted = ReadonlyMap<string, readonly string[]>;

const deletedPaths = (changes: readonly RawChange[]): Deleted =>
  Map.groupBy(
    changes.flatMap(({ change, path }) => (change === "deleted" ? [path] : [])),
    (path) => path.toLowerCase(),
  );

/**
 * Whether the entry at `path` is one the rewind deletes, which the tree it
 * first keeps holds. A case-insensitive disk answers for another spelling
 * with that entry, so another spelling counts when both name one entry on
 * disk.
 */
const deletedHere = (
  worktree: CheckpointWorktree,
  deleted: Deleted,
  path: string,
) =>
  Effect.forEach(deleted.get(path.toLowerCase()) ?? [], (other) =>
    other === path ? Effect.succeed(true) : worktree.sameEntry(other, path),
  ).pipe(Effect.map((answers) => answers.includes(true)));

/**
 * What stands where the rewind adds `path`: nothing, a folder to look
 * inside, or an entry no checkpoint keeps. A folder above the path is never
 * in the way, and neither is an entry the rewind deletes.
 */
const standing = Effect.fn("SessionCheckpoint.standing")(function* (
  worktree: CheckpointWorktree,
  deleted: Deleted,
  path: string,
) {
  const entries = [...foldersAbove(path), path];
  const kinds = yield* Effect.forEach(entries, (entry) =>
    worktree.pathKind(entry),
  );
  const at = kinds.findIndex((kind) => kind !== "directory");
  if (at === -1) return { folder: path };
  const entry = entries[at] ?? path;
  if (kinds[at] === "missing") return {};
  return (yield* deletedHere(worktree, deleted, entry))
    ? {}
    : { blocks: entry };
});

/** Lists each file under the pathspecs that the index lacks, ignored ones too. */
const OTHERS_UNDER = [
  "--literal-pathspecs",
  "ls-files",
  "-z",
  "--others",
  "--",
];

/**
 * The entries inside these folders that the worktree's tree lacks, such as
 * ignored or copied files: the rewind would replace each folder with a file.
 */
const unkeptUnder = Effect.fn("SessionCheckpoint.unkeptUnder")(function* (
  worktree: CheckpointWorktree,
  tree: string,
  folders: readonly string[],
) {
  if (folders.length === 0) return [];
  const index = yield* worktree.index;
  const message = "Git could not list the files where the rewind writes.";
  yield* required(worktree, {
    gitArguments: ["read-tree", tree],
    indexFile: index,
    message,
  });
  const listed = yield* required(worktree, {
    gitArguments: [...OTHERS_UNDER, ...folders],
    indexFile: index,
    message,
  });
  return listed.split("\0").filter((path) => path !== "");
}, Effect.scoped);

const inTheWay = (first: string, count: number) =>
  makeNodeRuntimeError(
    "storage_conflict",
    `Something no checkpoint keeps stands where the rewind writes: ${first}${count > 1 ? ` and ${String(count - 1)} more` : ""}; move it away, then preview again.`,
  );

/**
 * The changes from the worktree's tree to the checkpoint's. It refuses a
 * rewind that would write where an entry stands that no checkpoint keeps:
 * a nested repository, whose files the tree holds as one commit, or an
 * entry outside the worktree's tree, which the rewind neither deletes nor
 * keeps first. It names the first and counts the rest.
 */
const vacantChanges = Effect.fn("SessionCheckpoint.vacantChanges")(function* (
  worktree: CheckpointWorktree,
  tree: string,
  revision: string,
) {
  const changes = yield* changesBetween(worktree, tree, revision);
  const deleted = deletedPaths(changes);
  const found = yield* Effect.forEach(
    changes.filter(({ change }) => change === "added"),
    ({ path }) => standing(worktree, deleted, path),
    { concurrency: 8 },
  );
  const blocking = [
    ...changes.flatMap(({ nested, path }) => (nested ? [path] : [])),
    ...found.flatMap((entry) =>
      entry.blocks === undefined ? [] : [entry.blocks],
    ),
    ...(yield* unkeptUnder(
      worktree,
      tree,
      found.flatMap((entry) =>
        entry.folder === undefined ? [] : [entry.folder],
      ),
    )),
  ];
  const [first] = blocking;
  if (first !== undefined)
    return yield* Effect.fail(inTheWay(first, blocking.length));
  return changes.map(({ change, path }): Change => ({ change, path }));
});

/** Refuses a rewind while the worktree's changed files pass the ceiling: the rewind would keep them in a checkpoint first. */
const requireWithinCeiling = Effect.fn(
  "SessionCheckpoint.requireWithinCeiling",
)(function* (access: CheckpointAccess, worktree: CheckpointWorktree) {
  const bytes = yield* worktree.pendingBytes;
  if (bytes > access.maximumBytes)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        `The worktree's changed files hold more than the ${String(access.maximumBytes)} bytes a checkpoint keeps, past its ceiling; commit or remove some, then preview again.`,
      ),
    );
});

/**
 * Refuses a checkpoint whose files are not all still there: its store borrows
 * the Project's objects, and Git in the Project (`git gc` after a history
 * rewrite) can remove one it shares. Git walks every tree and blob of the
 * checkpoint and fails on a missing one; it prints their count alone, so a
 * large tree stays within the output cap. It runs before any write.
 */
const requireWhole = Effect.fn("SessionCheckpoint.requireWhole")(function* (
  worktree: CheckpointWorktree,
  checkpoint: Pick<Stored, "id" | "revision">,
) {
  const walked = yield* worktree.git([
    "rev-list",
    "--objects",
    "--no-walk",
    "--missing=error",
    "--count",
    checkpoint.revision,
  ]);
  if (walked.exitCode !== 0)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "repository_invalid",
        `Checkpoint ${checkpoint.id} lost files Git removed from the Project's repository (such as by git gc), so it cannot be restored; nothing changed.`,
      ),
    );
});

/**
 * What rewinding to the checkpoint would change; it writes nothing, not even
 * to the store: the objects of its snapshot go to a scratch folder. It
 * refuses a checkpoint that is not whole, changed files past the ceiling, and
 * a path the rewind adds where something no checkpoint keeps already stands.
 */
export const reviewRewind = Effect.fn("SessionCheckpoint.review")(function* (
  access: CheckpointAccess,
  sessionId: string,
  checkpointId: string,
) {
  const worktree = yield* (yield* access.live(sessionId)).apart;
  const checkpoint = yield* findCheckpoint(worktree, sessionId, checkpointId);
  yield* requireWhole(worktree, checkpoint);
  yield* requireWithinCeiling(access, worktree);
  const { tree, uncommitted } = yield* worktree.snapshot;
  const changes = yield* vacantChanges(worktree, tree, checkpoint.revision);
  const changed = new Set(changes.map(({ path }) => path));
  return {
    changes: changes.slice(0, MAX_REWIND_PREVIEW_FILES),
    checkpointRevision: checkpoint.revision,
    totalChanges: changes.length,
    unsaved: uncommitted
      .filter((path) => changed.has(path))
      .slice(0, MAX_REWIND_PREVIEW_FILES),
    worktreeTree: tree,
  };
}, Effect.scoped);

/** Rewrites the worktree's files from `from`'s tree to `to`'s: added, changed and removed alike. */
const restore = Effect.fn("SessionCheckpoint.restore")(function* (
  worktree: CheckpointWorktree,
  from: string,
  to: string,
) {
  const index = yield* worktree.index;
  const message = "Git could not rewind the worktree.";
  yield* required(worktree, {
    gitArguments: ["read-tree", from],
    indexFile: index,
    message,
  });
  yield* worktree.git(["update-index", "-q", "--refresh"], index);
  yield* required(worktree, {
    gitArguments: ["read-tree", "--reset", "-u", to],
    indexFile: index,
    message,
  });
}, Effect.scoped);

const changedSincePreview = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The worktree or the checkpoint changed since the rewind preview: preview it again.",
    true,
  );

type RewindTarget = {
  readonly checkpointId: string;
  readonly checkpointRevision: string;
  readonly commandId: string;
  readonly sessionId: string;
  readonly worktreeTree: string;
};

/** A checkpoint a rewind kept, with the tree it holds. */
type Kept = Ref & { readonly tree: string };

/**
 * Rewrites the worktree's files from `from`'s tree to the kept checkpoint's,
 * then drops that checkpoint once a snapshot shows the files are back. It
 * fails, keeping the checkpoint, when they are not.
 */
const putBack = Effect.fn("SessionCheckpoint.putBack")(function* (
  worktree: CheckpointWorktree,
  sessionId: string,
  input: { readonly from: string; readonly kept: Kept },
) {
  yield* restore(worktree, input.from, input.kept.revision);
  const { tree } = yield* worktree.snapshot;
  if (tree !== input.kept.tree)
    return yield* Effect.fail(
      gitFailed("The worktree's files differ from the kept checkpoint's."),
    );
  yield* drop(worktree, sessionId, [input.kept]);
});

const rollBackFailed = (
  error: NodeRuntimeError,
  input: { readonly kept: Kept; readonly sessionId: string },
) =>
  Effect.logError(
    "maia.node.session_rewind_rollback_failed",
    new Map<string, unknown>([
      ["code", error.code],
      ["kept", input.kept.id],
      ["sessionId", input.sessionId],
    ]),
  ).pipe(
    Effect.andThen(
      Effect.fail(
        gitFailed(
          `Git could not rewind the worktree, nor put all its files back; checkpoint ${input.kept.id} keeps them as they were before the rewind.`,
        ),
      ),
    ),
  );

/** Puts the files back after a rewind failed part way, then fails; when that fails too, it names the checkpoint that keeps them. */
const rollBack = (
  worktree: CheckpointWorktree,
  input: { readonly kept: Kept; readonly sessionId: string },
) =>
  worktree.snapshot.pipe(
    Effect.flatMap(({ tree }) =>
      putBack(worktree, input.sessionId, { from: tree, kept: input.kept }),
    ),
    Effect.matchEffect({
      onFailure: (error) => rollBackFailed(error, input),
      onSuccess: () =>
        Effect.fail(
          gitFailed(
            "Git could not rewind the worktree; the Node put its files back as they were.",
          ),
        ),
    }),
  );

/** The checkpoint the preview saw, at the commit it saw, still whole. */
const previewedTarget = Effect.fn("SessionCheckpoint.previewedTarget")(
  function* (worktree: CheckpointWorktree, input: RewindTarget) {
    const target = yield* findCheckpoint(
      worktree,
      input.sessionId,
      input.checkpointId,
    );
    if (target.revision !== input.checkpointRevision)
      return yield* Effect.fail(changedSincePreview());
    yield* requireWhole(worktree, target);
    return target;
  },
);

/** Rewrites the files from `from`'s tree to `to`'s, or puts them back from the kept checkpoint when Git fails part way. */
const restoreOrRollBack = (
  worktree: CheckpointWorktree,
  input: {
    readonly from: string;
    readonly kept: Kept;
    readonly sessionId: string;
    readonly to: string;
  },
) =>
  restore(worktree, input.from, input.to).pipe(
    Effect.catch(() => rollBack(worktree, input)),
  );

/**
 * Rewinds the worktree to the checkpoint the preview saw, if its files are
 * still the tree the preview saw, the checkpoint is whole, the changed files
 * are within the ceiling and nothing stands where it writes. It first keeps
 * those files in a `rewind` checkpoint, which it answers, and drops none:
 * the caller trims once it recorded the rewind. When the rewrite fails part
 * way, it puts those files back and drops that checkpoint, or names it when
 * putting them back fails too.
 */
export const rewindTo = Effect.fn("SessionCheckpoint.rewind")(function* (
  access: CheckpointAccess,
  input: RewindTarget,
) {
  const worktree = yield* access.live(input.sessionId);
  const target = yield* previewedTarget(worktree, input);
  yield* requireWithinCeiling(access, worktree);
  const { head, tree } = yield* worktree.snapshot;
  if (tree !== input.worktreeTree)
    return yield* Effect.fail(changedSincePreview());
  yield* vacantChanges(worktree, tree, target.revision);
  const kept = yield* record(worktree, input.sessionId, {
    head,
    label: { commandId: input.commandId, kind: "rewind" },
    tree,
  });
  yield* restoreOrRollBack(worktree, {
    from: tree,
    kept: { ...kept, tree },
    sessionId: input.sessionId,
    to: target.revision,
  });
  return kept.id;
});

/**
 * Puts back the files a rewind replaced, from the checkpoint it kept, then
 * drops that checkpoint. Like the rewind, it refuses when something no
 * checkpoint keeps stands where it writes.
 */
export const undoRewind = Effect.fn("SessionCheckpoint.undo")(function* (
  access: CheckpointAccess,
  sessionId: string,
  kept: string,
) {
  const worktree = yield* access.live(sessionId);
  const checkpoint = yield* findCheckpoint(worktree, sessionId, kept);
  const { tree } = yield* worktree.snapshot;
  yield* vacantChanges(worktree, tree, checkpoint.revision);
  const keptTree = yield* required(worktree, {
    gitArguments: ["rev-parse", "--verify", `${checkpoint.revision}^{tree}`],
    message: "Git could not read the kept checkpoint.",
  });
  yield* putBack(worktree, sessionId, {
    from: tree,
    kept: { ...checkpoint, tree: keptTree.trim() },
  });
});

/** A coding Session's file checkpoints over the worktree service's Git. */
export type SessionCheckpoints = {
  /**
   * Runs `effect` while it holds the Session's one permit. A rewind with its
   * receipt, a turn's checkpoint and a turn's claim each take it, so a turn
   * never starts during a rewind and two rewinds never overlap.
   */
  readonly exclusive: <TValue, TError, TContext>(
    sessionId: string,
    effect: Effect.Effect<TValue, TError, TContext>,
  ) => Effect.Effect<TValue, TError, TContext>;
  /** Drops the Session's permit once the Node prunes its worktree. */
  readonly forget: (sessionId: string) => Effect.Effect<void>;
  readonly list: (sessionId: string) => Failing<readonly Checkpoint[]>;
  readonly review: (
    sessionId: string,
    checkpointId: string,
  ) => Failing<Effect.Success<ReturnType<typeof reviewRewind>>>;
  readonly rewind: (input: RewindTarget) => Failing<string>;
  /** Drops the oldest checkpoints past the kept number, never `spare`; run it under the permit, and a failure stays in the log. */
  readonly trim: (sessionId: string, spare: string) => Effect.Effect<void>;
  /** Checkpoints the files after a turn ended; a Session without its own worktree has none, and a failure stays in the log. */
  readonly turn: (sessionId: string, turnId: string) => Effect.Effect<void>;
  readonly undo: (sessionId: string, kept: string) => Failing<void>;
};

/** One permit per Session, made on first use and dropped with the worktree. */
const sessionPermits = () => {
  const permits = new Map<string, Semaphore.Semaphore>();
  const permitOf = (sessionId: string) => {
    const known = permits.get(sessionId);
    if (known !== undefined) return known;
    const made = Semaphore.makeUnsafe(1);
    permits.set(sessionId, made);
    return made;
  };
  return {
    exclusive: <TValue, TError, TContext>(
      sessionId: string,
      effect: Effect.Effect<TValue, TError, TContext>,
    ) =>
      Effect.suspend(() => Semaphore.withPermit(permitOf(sessionId), effect)),
    forget: (sessionId: string) =>
      Effect.sync(() => {
        permits.delete(sessionId);
      }),
  };
};

/** Checkpoints the files after a turn ended; a failure stays in the log. */
const loggedTurn = (
  access: CheckpointAccess,
  sessionId: string,
  turnId: string,
) =>
  checkpointTurn(access, sessionId, turnId).pipe(
    Effect.catch((error) =>
      error.code === "configuration_invalid"
        ? Effect.void
        : Effect.logWarning(
            "maia.node.session_checkpoint_failed",
            new Map<string, unknown>([
              ["code", error.code],
              ["sessionId", sessionId],
              ["turnId", turnId],
            ]),
          ),
    ),
  );

/** Trims the Session's checkpoints once the Node recorded a rewind; a failure stays in the log. */
const loggedTrim = (
  access: CheckpointAccess,
  sessionId: string,
  spare: string,
) =>
  access.live(sessionId).pipe(
    Effect.flatMap((worktree) => trim(worktree, sessionId, spare)),
    Effect.catch((error) =>
      Effect.logWarning(
        "maia.node.session_checkpoint_trim_failed",
        new Map<string, unknown>([
          ["code", error.code],
          ["sessionId", sessionId],
        ]),
      ),
    ),
  );

export const makeSessionCheckpoints = (
  access: CheckpointAccess,
): SessionCheckpoints => {
  const { exclusive, forget } = sessionPermits();
  return {
    exclusive,
    forget,
    list: (sessionId) => listCheckpoints(access, sessionId),
    review: (sessionId, checkpointId) =>
      reviewRewind(access, sessionId, checkpointId),
    rewind: (input) => rewindTo(access, input),
    trim: (sessionId, spare) => loggedTrim(access, sessionId, spare),
    turn: (sessionId, turnId) =>
      exclusive(sessionId, loggedTurn(access, sessionId, turnId)),
    undo: (sessionId, kept) => undoRewind(access, sessionId, kept),
  };
};
