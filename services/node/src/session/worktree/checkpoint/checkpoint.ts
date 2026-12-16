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
 */
export type CheckpointWorktree = {
  /** Runs Git in the worktree, against `indexFile` when given. */
  readonly git: (
    arguments_: readonly string[],
    indexFile?: string,
  ) => Failing<CheckpointGitAnswer>;
  /** A private index file, removed when the caller's scope closes. */
  readonly index: Effect.Effect<string, NodeRuntimeError, Scope.Scope>;
  /** HEAD, the tree a commit of the worktree would hold, and the paths that differ from HEAD. */
  readonly snapshot: Failing<{
    readonly head: string;
    readonly tree: string;
    readonly uncommitted: readonly string[];
  }>;
};

export type CheckpointAccess = {
  readonly live: (sessionId: string) => Failing<CheckpointWorktree>;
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
  if (!/^[1-9]\d{0,8}$/u.test(id) || value === undefined) return [];
  const base = {
    createdAt: new Date(date).toISOString(),
    id,
    revision,
  };
  if (kind === "turn") return [{ ...base, kind, turnId: value }];
  return kind === "rewind" ? [{ ...base, commandId: value, kind }] : [];
};

/** The Session's checkpoints, oldest first. */
const readStored = (worktree: CheckpointWorktree, sessionId: string) =>
  required(worktree, {
    gitArguments: [
      "for-each-ref",
      "--format=%(refname:lstrip=4)%09%(objectname)%09%(committerdate:iso-strict)%09%(contents:subject)",
      prefixOf(sessionId),
    ],
    message: "Git could not list the Session's checkpoints.",
  }).pipe(
    Effect.map((output) =>
      output
        .split("\n")
        .flatMap(parseLine)
        .toSorted((left, right) => Number(left.id) - Number(right.id)),
    ),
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
      required(worktree, {
        gitArguments: [
          "update-ref",
          "-d",
          `${prefixOf(sessionId)}${id}`,
          revision,
        ],
        message: "Git could not drop a checkpoint.",
      }),
    { discard: true },
  );

/** Drops the oldest checkpoints past the kept number. */
const trim = (
  worktree: CheckpointWorktree,
  sessionId: string,
  references: readonly Ref[],
) =>
  drop(
    worktree,
    sessionId,
    references.slice(
      0,
      Math.max(0, references.length - SESSION_CHECKPOINTS_KEPT),
    ),
  );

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
  yield* required(worktree, {
    gitArguments: ["update-ref", ref, revision, ""],
    message,
  });
  return revision;
});

/** Records `tree` on top of `head` under the Session's next checkpoint number, then trims the oldest. */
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
  yield* trim(worktree, sessionId, [...stored, { id, revision }]);
  return id;
});

/** Checkpoints the worktree's files after a turn ended. */
export const checkpointTurn = Effect.fn("SessionCheckpoint.turn")(function* (
  access: CheckpointAccess,
  sessionId: string,
  turnId: string,
) {
  const worktree = yield* access.live(sessionId);
  const { head, tree } = yield* worktree.snapshot;
  yield* record(worktree, sessionId, {
    head,
    label: { kind: "turn", turnId },
    tree,
  });
});

export const listCheckpoints = (
  access: CheckpointAccess,
  sessionId: string,
): Failing<readonly Checkpoint[]> =>
  access.live(sessionId).pipe(
    Effect.flatMap((worktree) => readStored(worktree, sessionId)),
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
  readStored(worktree, sessionId).pipe(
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

/** The files that turn `from` into `to`, as `-z` name-status pairs. */
const parseChanges = (output: string): readonly Change[] => {
  const fields = output.split("\0");
  return Array.from({ length: Math.floor(fields.length / 2) }, (_, index) => ({
    code: fields[index * 2] ?? "",
    path: fields[index * 2 + 1] ?? "",
  })).flatMap(({ code, path }) =>
    path.length > 0 ? [{ change: changeOf(code), path }] : [],
  );
};

const changesBetween = (
  worktree: CheckpointWorktree,
  from: string,
  to: string,
) =>
  required(worktree, {
    gitArguments: [
      "diff-tree",
      "-r",
      "-z",
      "--no-renames",
      "--name-status",
      from,
      to,
    ],
    message: "Git could not compare the worktree with the checkpoint.",
  }).pipe(Effect.map(parseChanges));

/**
 * The files the rewind adds that the worktree holds already, outside any
 * checkpoint: ignored or copied in. The rewind overwrites them and keeps no
 * copy, so the preview names them.
 */
const overwritten = (worktree: CheckpointWorktree, added: readonly string[]) =>
  added.length === 0
    ? Effect.succeed([])
    : required(worktree, {
        gitArguments: [
          "ls-files",
          "-z",
          "--others",
          "--directory",
          "--no-empty-directory",
        ],
        message: "Git could not list the worktree's untracked files.",
      }).pipe(
        Effect.map((output) => {
          const present = output.split("\0").filter((entry) => entry !== "");
          return added.filter((path) =>
            present.some(
              (entry) =>
                entry === path ||
                (entry.endsWith("/") && path.startsWith(entry)),
            ),
          );
        }),
      );

/** What rewinding to the checkpoint would change; it writes nothing. */
export const reviewRewind = Effect.fn("SessionCheckpoint.review")(function* (
  access: CheckpointAccess,
  sessionId: string,
  checkpointId: string,
) {
  const worktree = yield* access.live(sessionId);
  const checkpoint = yield* findCheckpoint(worktree, sessionId, checkpointId);
  const { tree, uncommitted } = yield* worktree.snapshot;
  const changes = yield* changesBetween(worktree, tree, checkpoint.revision);
  const changed = new Set(changes.map(({ path }) => path));
  const replaced = yield* overwritten(
    worktree,
    changes.flatMap(({ change, path }) => (change === "added" ? [path] : [])),
  );
  return {
    changes: changes.slice(0, MAX_REWIND_PREVIEW_FILES),
    checkpointRevision: checkpoint.revision,
    totalChanges: changes.length,
    unsaved: [
      ...uncommitted.filter((path) => changed.has(path)),
      ...replaced,
    ].slice(0, MAX_REWIND_PREVIEW_FILES),
    worktreeTree: tree,
  };
});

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

/**
 * The checkpoint an earlier run of the same command kept, when the files
 * are rewound already; any other change since the preview refuses.
 */
const rewoundBefore = Effect.fn("SessionCheckpoint.rewoundBefore")(function* (
  worktree: CheckpointWorktree,
  stored: readonly Stored[],
  input: RewindTarget & { readonly tree: string },
) {
  const done = stored.findLast(
    ({ commandId }) => commandId === input.commandId,
  );
  const target = yield* required(worktree, {
    gitArguments: [
      "rev-parse",
      "--verify",
      `${input.checkpointRevision}^{tree}`,
    ],
    message: "Git could not read the checkpoint.",
  });
  if (done !== undefined && input.tree === target.trim()) return done.id;
  return yield* Effect.fail(changedSincePreview());
});

/**
 * Rewinds the worktree to the checkpoint the preview saw, if its files are
 * still the tree the preview saw. It first keeps those files in a `rewind`
 * checkpoint, which it answers. A retry of the same command that finds the
 * files rewound already answers that checkpoint and rewrites nothing.
 */
export const rewindTo = Effect.fn("SessionCheckpoint.rewind")(function* (
  access: CheckpointAccess,
  input: RewindTarget,
) {
  const worktree = yield* access.live(input.sessionId);
  const stored = yield* readStored(worktree, input.sessionId);
  const target = stored.find(({ id }) => id === input.checkpointId);
  if (target === undefined)
    return yield* Effect.fail(noCheckpoint(input.checkpointId));
  if (target.revision !== input.checkpointRevision)
    return yield* Effect.fail(changedSincePreview());
  const { head, tree } = yield* worktree.snapshot;
  if (tree !== input.worktreeTree)
    return yield* rewoundBefore(worktree, stored, { ...input, tree });
  const kept = yield* record(worktree, input.sessionId, {
    head,
    label: { commandId: input.commandId, kind: "rewind" },
    tree,
  });
  yield* restore(worktree, tree, target.revision);
  return kept;
});

/** Puts back the files a rewind replaced, from the checkpoint it kept. */
export const undoRewind = Effect.fn("SessionCheckpoint.undo")(function* (
  access: CheckpointAccess,
  sessionId: string,
  kept: string,
) {
  const worktree = yield* access.live(sessionId);
  const checkpoint = yield* findCheckpoint(worktree, sessionId, kept);
  const { tree } = yield* worktree.snapshot;
  yield* restore(worktree, tree, checkpoint.revision);
});

/** Drops every checkpoint of the Session, right before its worktree goes. */
export const dropCheckpoints = Effect.fn("SessionCheckpoint.drop")(function* (
  worktree: CheckpointWorktree,
  sessionId: string,
) {
  yield* drop(worktree, sessionId, yield* readStored(worktree, sessionId));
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
    turn: (sessionId, turnId) =>
      exclusive(sessionId, loggedTurn(access, sessionId, turnId)),
    undo: (sessionId, kept) => undoRewind(access, sessionId, kept),
  };
};
