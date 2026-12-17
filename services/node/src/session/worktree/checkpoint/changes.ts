import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import {
  type Change,
  type CheckpointWorktree,
  pathsIn,
  required,
  type TreeFile,
} from "./worktree.js";

/** Git's mode for a nested repository or a submodule: a commit, not files. */
const GITLINK = "160000";

/** Git's mode for a path a tree lacks. */
export const ABSENT = "000000";

/** Git's modes for a regular file, whose bytes and permissions a checkout writes. */
const REGULAR = new Set(["100644", "100755"]);

/** A path the rewind changes, with its entry in the tree it leaves and in the tree it writes; a missing entry has mode `000000`. */
export type PlannedChange = Change & {
  readonly from: Omit<TreeFile, "path">;
  readonly to: Omit<TreeFile, "path">;
};

/** Git's status letter as the change a rewind makes to the worktree. */
const changeOf = (code: string): Change["change"] => {
  if (code.startsWith("A")) return "added";
  return code.startsWith("D") ? "deleted" : "modified";
};

/** The files that turn `from` into `to`, as `-z` raw pairs: `:modes objects status` and the path. */
const parseChanges = (output: string): readonly PlannedChange[] => {
  const fields = output.split("\0");
  return Array.from({ length: Math.floor(fields.length / 2) }, (_, index) => ({
    meta: fields[index * 2] ?? "",
    path: fields[index * 2 + 1] ?? "",
  })).flatMap(({ meta, path }) => {
    const [fromMode = "", toMode = "", fromOid = "", toOid = "", code = ""] =
      meta.slice(1).split(" ");
    return path.length > 0
      ? [
          {
            change: changeOf(code),
            from: { mode: fromMode, oid: fromOid },
            path,
            to: { mode: toMode, oid: toOid },
          },
        ]
      : [];
  });
};

/** Each path that differs between trees (or commits) `from` and `to`. */
export const changesBetween = (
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

const deletedPaths = (changes: readonly PlannedChange[]): Deleted =>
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
  return pathsIn(
    yield* required(worktree, {
      gitArguments: [...OTHERS_UNDER, ...folders],
      indexFile: index,
      message,
    }),
  );
}, Effect.scoped);

/** ` and N more` past the first of `count`. */
export const andMore = (count: number) =>
  count > 1 ? ` and ${String(count - 1)} more` : "";

const inTheWay = (first: string, count: number) =>
  makeNodeRuntimeError(
    "storage_conflict",
    `Something no checkpoint keeps stands where the rewind writes: ${first}${andMore(count)}; move it away, then preview again.`,
  );

/**
 * The changes from the worktree's tree to the checkpoint's. It refuses a
 * rewind that would write where an entry stands that no checkpoint keeps:
 * a nested repository, whose files the tree holds as one commit, or an
 * entry outside the worktree's tree, which the rewind neither deletes nor
 * keeps first. It names the first and counts the rest.
 */
export const vacantChanges = Effect.fn("SessionCheckpoint.vacantChanges")(
  function* (worktree: CheckpointWorktree, tree: string, revision: string) {
    const changes = yield* changesBetween(worktree, tree, revision);
    const deleted = deletedPaths(changes);
    const found = yield* Effect.forEach(
      changes.filter(({ change }) => change === "added"),
      ({ path }) => standing(worktree, deleted, path),
      { concurrency: 8 },
    );
    const blocking = [
      ...changes.flatMap(({ from, path, to }) =>
        from.mode === GITLINK && to.mode !== GITLINK ? [path] : [],
      ),
      ...found.flatMap((entry) => entry.blocks ?? []),
      ...(yield* unkeptUnder(
        worktree,
        tree,
        found.flatMap((entry) => entry.folder ?? []),
      )),
    ];
    const [first] = blocking;
    if (first !== undefined)
      return yield* Effect.fail(inTheWay(first, blocking.length));
    return changes;
  },
);

/**
 * Refuses a rewind over a file whose bytes or permissions on disk a
 * checkpoint cannot keep as they are: Git would write back others, such as line
 * endings it normalizes or its default mode, so the rewind could not be
 * undone byte for byte.
 */
export const requireExact = Effect.fn("SessionCheckpoint.requireExact")(
  function* (worktree: CheckpointWorktree, changes: readonly PlannedChange[]) {
    const inexact = yield* worktree.inexact(
      changes.flatMap(({ from, path }) =>
        REGULAR.has(from.mode) ? [{ ...from, path }] : [],
      ),
    );
    const [first] = inexact;
    if (first !== undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          `A file where the rewind writes holds bytes or permissions a checkpoint cannot keep exactly, such as line endings or a mode Git would change: ${first}${andMore(inexact.length)}; commit, move or reset it, then preview again.`,
        ),
      );
  },
);
