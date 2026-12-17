import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import { ABSENT, andMore, type PlannedChange } from "./changes.js";
import {
  type CheckpointWorktree,
  gitFailed,
  inBatches,
  pathsIn,
  required,
} from "./worktree.js";

/** The most paths one Git command line names. */
const BATCH = 500;

/** A changed path, and whether the tree to match holds it. */
type Expected = { readonly path: string; readonly present: boolean };

/** The paths whose files on disk differ from `tree`'s entries, compared through a private index of the tree, so ignore rules play no part. */
const differing = Effect.fn("SessionCheckpoint.differing")(function* (
  worktree: CheckpointWorktree,
  tree: string,
) {
  const index = yield* worktree.index;
  const message = "Git could not compare the worktree's files with a tree.";
  yield* required(worktree, {
    gitArguments: ["read-tree", tree],
    indexFile: index,
    message,
  });
  yield* worktree.git(["update-index", "-q", "--refresh"], index);
  const listed = yield* required(worktree, {
    gitArguments: ["diff-files", "--name-only", "-z"],
    indexFile: index,
    message,
  });
  return new Set(pathsIn(listed));
}, Effect.scoped);

/**
 * The paths that hold on disk what `tree` holds: Git finds no difference
 * from the tree's entry, or both the tree and the disk lack the path.
 */
const matching = Effect.fn("SessionCheckpoint.matching")(function* (
  worktree: CheckpointWorktree,
  tree: string,
  expected: readonly Expected[],
) {
  const differ = yield* differing(worktree, tree);
  const missing = yield* Effect.forEach(expected, ({ path }) =>
    worktree.pathKind(path).pipe(Effect.map((kind) => kind === "missing")),
  );
  return new Set(
    expected.flatMap(({ path, present }, at) =>
      (present ? !differ.has(path) : missing[at]) ? [path] : [],
    ),
  );
});

const fromSide = (changes: readonly PlannedChange[]): readonly Expected[] =>
  changes.map(({ from, path }) => ({ path, present: from.mode !== ABSENT }));

const toSide = (changes: readonly PlannedChange[]): readonly Expected[] =>
  changes.map(({ path, to }) => ({ path, present: to.mode !== ABSENT }));

/** The `update-index` arguments that set these paths as the tree they lead to holds them, in batches: removals, then entries. */
const entriesOf = (changes: readonly PlannedChange[]) => [
  ...inBatches(
    changes.filter(({ to }) => to.mode === ABSENT),
    BATCH,
  ).map((batch) => ["--force-remove", "--", ...batch.map(({ path }) => path)]),
  ...inBatches(
    changes.filter(({ to }) => to.mode !== ABSENT),
    BATCH,
  ).map((batch) => [
    "--add",
    "--replace",
    ...batch.flatMap(({ path, to }) => [
      "--cacheinfo",
      `${to.mode},${to.oid},${path}`,
    ]),
  ]),
];

/** The tree `base` with these changed paths as the tree they lead to holds them. */
const treeWith = Effect.fn("SessionCheckpoint.treeWith")(function* (
  worktree: CheckpointWorktree,
  base: string,
  changes: readonly PlannedChange[],
) {
  const index = yield* worktree.index;
  const run = (gitArguments: readonly string[]) =>
    required(worktree, {
      gitArguments,
      indexFile: index,
      message: "Git could not record what the worktree's files hold.",
    });
  yield* run(["read-tree", base]);
  yield* Effect.forEach(
    entriesOf(changes),
    (entries) => run(["update-index", ...entries]),
    { discard: true },
  );
  return (yield* run(["write-tree"])).trim();
}, Effect.scoped);

const drifted = (first: string, count: number) =>
  makeNodeRuntimeError(
    "storage_conflict",
    `Something changed where the rewind wrote since it ran: ${first}${andMore(count)}; the Node puts back no file it cannot match.`,
  );

/**
 * The tree the worktree holds at the paths the rewind changed from `kept`
 * to `target`: each must still hold what one of them holds, or this fails
 * naming the others. Its objects go where `worktree` writes them.
 */
export const actualTree = Effect.fn("SessionCheckpoint.actualTree")(function* (
  worktree: CheckpointWorktree,
  input: { readonly kept: string; readonly target: string },
  changes: readonly PlannedChange[],
) {
  const atKept = yield* matching(worktree, input.kept, fromSide(changes));
  const rewound = changes.filter(({ path }) => !atKept.has(path));
  if (rewound.length === 0) return input.kept;
  const atTarget = yield* matching(worktree, input.target, toSide(rewound));
  const lost = rewound.filter(({ path }) => !atTarget.has(path));
  const [first] = lost;
  if (first !== undefined)
    return yield* Effect.fail(drifted(first.path, lost.length));
  return yield* treeWith(worktree, input.kept, rewound);
});

/** Fails unless every changed path holds on disk what `tree` holds. */
export const requireAt = Effect.fn("SessionCheckpoint.requireAt")(function* (
  worktree: CheckpointWorktree,
  tree: string,
  changes: readonly PlannedChange[],
) {
  const at = yield* matching(worktree, tree, fromSide(changes));
  if (changes.some(({ path }) => !at.has(path)))
    return yield* Effect.fail(
      gitFailed("The worktree's files differ from the kept checkpoint's."),
    );
});

/** Whether Git wrote the files, failed or stopped part way, or the worktree's folder moved meanwhile. */
export type Rewritten = "failed" | "moved" | "written";

/**
 * Rewrites the worktree's files from tree `from` to tree `to` with Git's
 * two-tree merge: it writes the paths that differ and no others, and
 * refuses before it writes any when one of them no longer holds what `from`
 * holds, or an untracked file, ignored or not, stands where it writes. It
 * checks the worktree's identity right before and right after Git runs.
 */
export const rewrite = (
  worktree: CheckpointWorktree,
  from: string,
  to: string,
): Effect.Effect<Rewritten> => {
  const intact = worktree.unmoved.pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  return Effect.gen(function* () {
    const index = yield* worktree.index;
    yield* required(worktree, {
      gitArguments: ["read-tree", from],
      indexFile: index,
      message: "Git could not read the worktree's files.",
    });
    yield* worktree.git(["update-index", "-q", "--refresh"], index);
    if (!(yield* intact)) return "moved" as const;
    const written = yield* worktree.git(
      ["read-tree", "-m", "-u", from, to],
      index,
    );
    if (!(yield* intact)) return "moved" as const;
    return written.exitCode === 0 ? ("written" as const) : ("failed" as const);
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => "failed" as const),
  );
};
