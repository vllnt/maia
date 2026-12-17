import {
  MAX_REWIND_PREVIEW_FILES,
  SESSION_CHECKPOINTS_KEPT,
} from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";

import { hash } from "../../../canonical-json/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import { changesBetween, requireExact, vacantChanges } from "./changes.js";
import { actualTree, requireAt, rewrite, type Rewritten } from "./rewrite.js";
import {
  type Change,
  type Checkpoint,
  type CheckpointAccess,
  type CheckpointWorktree,
  type Failing,
  gitFailed,
  required,
  requiredRef,
} from "./worktree.js";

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

/** Drops these checkpoints, then the objects of the store no checkpoint reaches any more. */
const dropAndPrune = (
  worktree: CheckpointWorktree,
  sessionId: string,
  references: readonly Ref[],
) =>
  drop(worktree, sessionId, references).pipe(
    Effect.andThen(
      requiredRef(
        worktree,
        ["prune", "--expire=now"],
        "Git could not remove the files of the dropped checkpoints.",
      ),
    ),
  );

/** Drops the oldest checkpoints past the kept number, never `spare`, then their objects. */
const trim = Effect.fn("SessionCheckpoint.trim")(function* (
  worktree: CheckpointWorktree,
  sessionId: string,
  spare?: string,
) {
  const stored = yield* readStored(worktree, sessionId);
  const past = stored.length - SESSION_CHECKPOINTS_KEPT;
  if (past <= 0) return;
  yield* dropAndPrune(
    worktree,
    sessionId,
    stored.filter(({ id }) => id !== spare).slice(0, past),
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

/**
 * Snapshots the worktree's files apart from the store, then makes the store
 * once and moves the snapshot's objects into it, unless the files the
 * snapshot staged pass the ceiling: then it logs the skip and answers
 * nothing, and the store gets none of them.
 */
const stagedTurn = Effect.fn("SessionCheckpoint.stagedTurn")(function* (
  access: CheckpointAccess,
  live: CheckpointWorktree,
  turn: { readonly sessionId: string; readonly turnId: string },
) {
  const worktree = yield* live.apart;
  const snapshot = yield* worktree.snapshot;
  const bytes = yield* worktree.bytesOf(snapshot.uncommitted);
  if (bytes <= access.maximumBytes) {
    yield* worktree.prepare;
    yield* worktree.keep;
    return snapshot;
  }
  yield* Effect.logWarning(
    "maia.node.session_checkpoint_skipped",
    new Map<string, unknown>([
      ["bytes", bytes],
      ["maximumBytes", access.maximumBytes],
      ["sessionId", turn.sessionId],
      ["turnId", turn.turnId],
    ]),
  );
  return;
}, Effect.scoped);

/** Checkpoints the worktree's files after a turn ended, unless the files it stages pass the byte ceiling. */
export const checkpointTurn = Effect.fn("SessionCheckpoint.turn")(function* (
  access: CheckpointAccess,
  sessionId: string,
  turnId: string,
) {
  const worktree = yield* access.live(sessionId);
  const staged = yield* stagedTurn(access, worktree, { sessionId, turnId });
  if (staged === undefined) return;
  yield* record(worktree, sessionId, {
    head: staged.head,
    label: { kind: "turn", turnId },
    tree: staged.tree,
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

/** Refuses changed files past the ceiling: a rewind keeps them in a checkpoint first. */
const requireWithinCeiling = Effect.fn(
  "SessionCheckpoint.requireWithinCeiling",
)(function* (
  access: CheckpointAccess,
  worktree: CheckpointWorktree,
  paths: readonly string[],
) {
  if ((yield* worktree.bytesOf(paths)) > access.maximumBytes)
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

/** The worktree's files as a snapshot holds them. */
type Snapshot = Effect.Success<CheckpointWorktree["snapshot"]>;

/**
 * The changes from the snapshot's tree to the checkpoint's. It refuses
 * changed files past the ceiling, a path where something no checkpoint keeps
 * stands, and a file whose bytes or permissions a checkpoint cannot keep.
 */
const reviewed = Effect.fn("SessionCheckpoint.reviewed")(function* (
  access: CheckpointAccess,
  worktree: CheckpointWorktree,
  input: { readonly revision: string; readonly snapshot: Snapshot },
) {
  yield* requireWithinCeiling(access, worktree, input.snapshot.uncommitted);
  const changes = yield* vacantChanges(
    worktree,
    input.snapshot.tree,
    input.revision,
  );
  yield* requireExact(worktree, changes);
  return changes;
});

/**
 * What rewinding to the checkpoint would change; it writes nothing, not even
 * to the store: the objects of its snapshot go to a scratch folder. It
 * refuses what a rewind refuses.
 */
export const reviewRewind = Effect.fn("SessionCheckpoint.review")(function* (
  access: CheckpointAccess,
  sessionId: string,
  checkpointId: string,
) {
  const worktree = yield* (yield* access.live(sessionId)).apart;
  const checkpoint = yield* findCheckpoint(worktree, sessionId, checkpointId);
  yield* requireWhole(worktree, checkpoint);
  const snapshot = yield* worktree.snapshot;
  const changes = yield* reviewed(access, worktree, {
    revision: checkpoint.revision,
    snapshot,
  });
  const changed = new Set(changes.map(({ path }) => path));
  return {
    changes: changes
      .slice(0, MAX_REWIND_PREVIEW_FILES)
      .map(({ change, path }): Change => ({ change, path })),
    checkpointRevision: checkpoint.revision,
    totalChanges: changes.length,
    unsaved: snapshot.uncommitted
      .filter((path) => changed.has(path))
      .slice(0, MAX_REWIND_PREVIEW_FILES),
    worktreeTree: snapshot.tree,
  };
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

/** The checkpoint a rewind kept, and the commit it rewound to. */
type Rewound = { readonly kept: Kept; readonly target: string };

const notPutBack = (rewritten: Rewritten, kept: string) =>
  gitFailed(
    rewritten === "moved"
      ? `The worktree's folder moved or was replaced while Git put its files back; checkpoint ${kept} keeps them as they were before the rewind.`
      : "Git could not put the worktree's files back.",
  );

/**
 * Puts back the files a rewind replaced, from the kept checkpoint's tree,
 * then drops that checkpoint once each path the rewind changed holds what it
 * keeps. Git writes the paths that still hold what the rewind wrote; it
 * refuses, writing nothing, when a path holds what neither tree holds, such
 * as an edit since the rewind, and leaves alone every file the rewind did not
 * change, ignored or new ones too.
 */
const putBack = Effect.fn("SessionCheckpoint.putBack")(function* (
  live: CheckpointWorktree,
  sessionId: string,
  { kept, target }: Rewound,
) {
  const worktree = yield* live.apart;
  const changes = yield* changesBetween(worktree, kept.tree, target);
  const actual = yield* actualTree(
    worktree,
    { kept: kept.tree, target },
    changes,
  );
  if (actual !== kept.tree) {
    const rewritten = yield* rewrite(worktree, actual, kept.tree);
    if (rewritten !== "written")
      return yield* Effect.fail(notPutBack(rewritten, kept.id));
  }
  yield* requireAt(worktree, kept.tree, changes);
  yield* dropAndPrune(live, sessionId, [kept]);
}, Effect.scoped);

const rollBackFailed = (
  error: NodeRuntimeError,
  input: Rewound & { readonly sessionId: string },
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
  input: Rewound & { readonly sessionId: string },
) =>
  putBack(worktree, input.sessionId, input).pipe(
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

/**
 * A rewind whose worktree folder moved or changed while Git wrote: Git may
 * have written to what now stands at its path, so the Node writes nothing
 * more there and names the checkpoint that keeps the files.
 */
const movedDuring = (kept: string) =>
  Effect.fail(
    gitFailed(
      `The worktree's folder moved or was replaced while Git rewrote its files, so Git may have written to what now stands at its path; checkpoint ${kept} keeps the files as they were before the rewind, and the Node put nothing back.`,
    ),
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

/**
 * The worktree's files, snapshot apart from the store; once they are still
 * the tree the preview saw and pass every check a review makes, the
 * snapshot's objects move into the store.
 */
const stagedRewind = Effect.fn("SessionCheckpoint.stagedRewind")(function* (
  access: CheckpointAccess,
  live: CheckpointWorktree,
  input: { readonly revision: string; readonly worktreeTree: string },
) {
  const worktree = yield* live.apart;
  const snapshot = yield* worktree.snapshot;
  if (snapshot.tree !== input.worktreeTree)
    return yield* Effect.fail(changedSincePreview());
  yield* reviewed(access, worktree, { revision: input.revision, snapshot });
  yield* worktree.keep;
  return snapshot;
}, Effect.scoped);

/** Rewrites the files from the kept tree to the target's, or puts them back when Git fails part way. */
const rewriteOrRollBack = (
  worktree: CheckpointWorktree,
  input: Rewound & { readonly sessionId: string },
) =>
  rewrite(worktree, input.kept.tree, input.target).pipe(
    Effect.flatMap((rewritten) => {
      if (rewritten === "written") return Effect.void;
      return rewritten === "moved"
        ? movedDuring(input.kept.id)
        : rollBack(worktree, input);
    }),
  );

/**
 * Rewinds the worktree to the checkpoint the preview saw, if its files are
 * still the tree the preview saw and pass every check a review makes. It
 * first keeps those files in a `rewind` checkpoint, which it answers, and
 * drops none: the caller trims once it recorded the rewind. When the rewrite
 * fails part way, it puts those files back and drops that checkpoint, or
 * names it when that fails too or the worktree's folder moved meanwhile.
 */
export const rewindTo = Effect.fn("SessionCheckpoint.rewind")(function* (
  access: CheckpointAccess,
  input: RewindTarget,
) {
  const worktree = yield* access.live(input.sessionId);
  const target = yield* previewedTarget(worktree, input);
  const { head, tree } = yield* stagedRewind(access, worktree, {
    revision: target.revision,
    worktreeTree: input.worktreeTree,
  });
  const kept = yield* record(worktree, input.sessionId, {
    head,
    label: { commandId: input.commandId, kind: "rewind" },
    tree,
  });
  yield* rewriteOrRollBack(worktree, {
    kept: { ...kept, tree },
    sessionId: input.sessionId,
    target: target.revision,
  });
  return kept.id;
});

/** Which rewind to undo: the checkpoint it kept, and the commit it rewound to. */
type UndoTarget = { readonly kept: string; readonly target: string };

/**
 * Puts back the files a rewind replaced, from the checkpoint it kept, then
 * drops that checkpoint. It refuses when a path the rewind changed holds
 * neither what it kept nor what it wrote.
 */
export const undoRewind = Effect.fn("SessionCheckpoint.undo")(function* (
  access: CheckpointAccess,
  sessionId: string,
  input: UndoTarget,
) {
  const worktree = yield* access.live(sessionId);
  const checkpoint = yield* findCheckpoint(worktree, sessionId, input.kept);
  const tree = yield* required(worktree, {
    gitArguments: ["rev-parse", "--verify", `${checkpoint.revision}^{tree}`],
    message: "Git could not read the kept checkpoint.",
  });
  yield* putBack(worktree, sessionId, {
    kept: { ...checkpoint, tree: tree.trim() },
    target: input.target,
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
  readonly undo: (sessionId: string, input: UndoTarget) => Failing<void>;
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
    undo: (sessionId, input) => undoRewind(access, sessionId, input),
  };
};
