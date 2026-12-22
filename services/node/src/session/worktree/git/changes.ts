import { Effect, Option } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";

import {
  exitCode,
  gitFailed,
  type GitInput,
  requireGit,
  runGit,
  type SessionGit,
} from "./run.js";
import { worktreePathspec } from "./snapshot.js";
import { ignoredIn } from "./status.js";

export type DiffFile = {
  readonly deletions?: number;
  readonly insertions?: number;
  readonly path: string;
  readonly previousPath?: string;
  readonly status:
    "added" | "copied" | "deleted" | "modified" | "renamed" | "type_changed";
};

const statusNames = new Map<string, DiffFile["status"]>([
  ["A", "added"],
  ["C", "copied"],
  ["D", "deleted"],
  ["M", "modified"],
  ["R", "renamed"],
  ["T", "type_changed"],
]);

type NameStatus = Pick<DiffFile, "path" | "previousPath" | "status">;

const nameStatusAt = (
  tokens: readonly string[],
  index: number,
): { readonly entry?: NameStatus; readonly next: number } => {
  const code = tokens[index]?.charAt(0) ?? "";
  const status = statusNames.get(code);
  const paired = code === "R" || code === "C";
  const first = tokens[index + 1];
  const second = paired ? tokens[index + 2] : undefined;
  const next = index + (paired ? 3 : 2);
  if (status === undefined || first === undefined) return { next };
  return {
    entry:
      second === undefined
        ? { path: first, status }
        : { path: second, previousPath: first, status },
    next,
  };
};

type EntryReader<TEntry> = (
  tokens: readonly string[],
  index: number,
) => { readonly entry?: TEntry; readonly next: number };

/** Walks NUL-separated Git output entry by entry. */
const collectEntries = <TEntry>(
  tokens: readonly string[],
  read: EntryReader<TEntry>,
): readonly TEntry[] => {
  const walk = (
    index: number,
    entries: readonly TEntry[],
  ): readonly TEntry[] => {
    if (index >= tokens.length - 1) return entries;
    const { entry, next } = read(tokens, index);
    return walk(next, entry === undefined ? entries : [...entries, entry]);
  };
  return walk(0, []);
};

/** `--name-status -z -M`: a status token, then one path or two for R and C. */
export const parseNameStatus = (output: string): readonly NameStatus[] =>
  collectEntries(output.split("\0"), nameStatusAt);

type LineCounts = Pick<DiffFile, "deletions" | "insertions">;

const lineCounts = (insertions: string, deletions: string): LineCounts =>
  /^\d+$/u.test(insertions) && /^\d+$/u.test(deletions)
    ? { deletions: Number(deletions), insertions: Number(insertions) }
    : {};

const numstatAt = (
  tokens: readonly string[],
  index: number,
): {
  readonly entry?: readonly [string, LineCounts];
  readonly next: number;
} => {
  const [insertions = "", deletions = "", path = ""] = (
    tokens[index] ?? ""
  ).split("\t");
  const renamed = path === "";
  const target = renamed ? tokens[index + 2] : path;
  const next = index + (renamed ? 3 : 1);
  return target === undefined
    ? { next }
    : { entry: [target, lineCounts(insertions, deletions)], next };
};

/**
 * `--numstat -z -M`: `added\tdeleted\tpath`, or `added\tdeleted\t` then the
 * old and new paths of a rename; binary files count `-`.
 */
export const parseNumstat = (output: string): ReadonlyMap<string, LineCounts> =>
  new Map(collectEntries(output.split("\0"), numstatAt));

const DIFF_FLAGS = ["--no-color", "--no-ext-diff", "--no-textconv", "-M"];

/** Where a diff reads: the live worktree through a private index, or two commits. */
export type DiffSource =
  | {
      readonly baseRevision: string;
      /** Paths the private index never stages. */
      readonly excluded: readonly string[];
      readonly gitDirectory: string;
      readonly indexFile: string;
      /** The private index starts as a copy of the worktree's own. */
      readonly indexSeeded: boolean;
      readonly kind: "worktree";
      readonly rootPath: string;
    }
  | {
      readonly baseRevision: string;
      readonly branchRevision: string;
      readonly kind: "commits";
      readonly rootPath: string;
    };

/** A live worktree's Git runs pinned to its own Git directory. */
const contextFor = (context: SessionGit, source: DiffSource): SessionGit =>
  source.kind === "worktree"
    ? { ...context, gitDirectory: source.gitDirectory }
    : context;

const diffArguments = (
  source: DiffSource,
  format: readonly string[],
): readonly string[] =>
  source.kind === "worktree"
    ? ["diff", "--cached", ...DIFF_FLAGS, ...format, source.baseRevision]
    : [
        "diff",
        ...DIFF_FLAGS,
        ...format,
        source.baseRevision,
        source.branchRevision,
      ];

const diffInput = (
  source: DiffSource,
  arguments_: readonly string[],
): GitInput => ({
  args: arguments_,
  ...(source.kind === "worktree" ? { indexFile: source.indexFile } : {}),
  rootPath: source.rootPath,
});

/**
 * The excluded paths the private index tracks or Git does not ignore. Git
 * refuses an exclusion that names an untracked, ignored file, and `add
 * --all` leaves such a file out on its own.
 */
const exclusionsFor = (
  context: SessionGit,
  source: Extract<DiffSource, { readonly kind: "worktree" }>,
) =>
  Effect.filter(source.excluded, (path) =>
    ignoredIn(
      context,
      { indexFile: source.indexFile, rootPath: source.rootPath },
      path,
    ).pipe(Effect.map((ignored) => !ignored)),
  );

/**
 * Stages the live worktree, untracked files included, into a private index
 * that leaves the worktree's own index untouched.
 */
const stagePrivateIndex = Effect.fn("SessionWorktree.stagePrivateIndex")(
  function* (
    context: SessionGit,
    source: Extract<DiffSource, { readonly kind: "worktree" }>,
  ) {
    if (!source.indexSeeded)
      yield* requireGit(
        context,
        diffInput(source, ["read-tree", "HEAD"]),
        "Git could not read the worktree head.",
      );
    const excluded = yield* exclusionsFor(context, source);
    yield* requireGit(
      context,
      diffInput(source, ["add", "--all", ...worktreePathspec(excluded)]),
      "Git could not stage the worktree for the diff.",
    );
  },
);

/** The files a coding Session changed against its base, with line counts. */
export const diffFiles = Effect.fn("SessionWorktree.diffFiles")(function* (
  outer: SessionGit,
  source: DiffSource,
) {
  const context = contextFor(outer, source);
  if (source.kind === "worktree") yield* stagePrivateIndex(context, source);
  const names = yield* requireGit(
    context,
    diffInput(source, diffArguments(source, ["--name-status", "-z"])),
    "Git could not list the changed files.",
  );
  const counts = parseNumstat(
    yield* requireGit(
      context,
      diffInput(source, diffArguments(source, ["--numstat", "-z"])),
      "Git could not count the changed lines.",
    ),
  );
  return parseNameStatus(names).map((entry): DiffFile => ({
    ...entry,
    ...counts.get(entry.path),
  }));
});

/**
 * The patch, or none when Git cannot produce it within the bound the Node
 * reads at once; the file list stays exact either way.
 */
export const diffPatch = (
  context: SessionGit,
  source: DiffSource,
  maximumOutputBytes: number,
): Effect.Effect<Option.Option<string>, NodeRuntimeError> =>
  runGit(contextFor(context, source), {
    ...diffInput(source, diffArguments(source, [])),
    maximumOutputBytes,
  }).pipe(
    Effect.flatMap((result) =>
      exitCode(result) === 0
        ? Effect.succeed(Option.some(result.stdout))
        : Effect.fail(gitFailed("Git could not produce the patch.")),
    ),
    Effect.catchIf(
      (error) => error.code === "repository_invalid",
      () => Effect.succeed(Option.none<string>()),
    ),
  );
