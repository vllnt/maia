import { Effect } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";

import {
  gitFailed,
  requireGit,
  requireRevision,
  type SessionGit,
} from "./run.js";

/**
 * The whole worktree except the files the Project copied in, such as `.env`:
 * they never reach the branch or the diff, even where the worktree's own
 * ignore rules miss them.
 */
export const worktreePathspec = (
  excluded: readonly string[],
): readonly string[] => [
  "--",
  ".",
  ...excluded.map((path) => `:(exclude,literal)${path}`),
];

/** Maia's own commit: its identity, no signing, no hooks. */
const SNAPSHOT_COMMIT = [
  "-c",
  "user.name=Maia",
  "-c",
  "user.email=maia@localhost",
  "-c",
  "commit.gpgsign=false",
  "commit",
  "--quiet",
  "--no-verify",
  "-m",
] as const;

export const requireSessionBranch = (
  context: SessionGit,
  input: { readonly branch: string; readonly rootPath: string },
) =>
  requireGit(
    context,
    { args: ["symbolic-ref", "--quiet", "HEAD"], rootPath: input.rootPath },
    "The worktree is not on its branch.",
  ).pipe(
    Effect.filterOrFail(
      (head) => head.trim() === `refs/heads/${input.branch}`,
      () => gitFailed("The worktree is not on its Session branch."),
    ),
  );

const STATUS_ARGUMENTS = [
  "status",
  "--porcelain=v1",
  "-z",
  "--untracked-files=all",
  "--ignore-submodules=none",
] as const;

const commitEverything = (
  context: SessionGit,
  input: {
    readonly excluded: readonly string[];
    readonly message: string;
    readonly rootPath: string;
  },
) =>
  requireGit(
    context,
    {
      args: ["add", "--all", ...worktreePathspec(input.excluded)],
      rootPath: input.rootPath,
    },
    "Git could not stage the worktree snapshot.",
  ).pipe(
    Effect.andThen(
      requireGit(
        context,
        {
          args: [...SNAPSHOT_COMMIT, input.message],
          rootPath: input.rootPath,
        },
        "Git could not commit the worktree snapshot.",
      ),
    ),
  );

const branchTip = (context: SessionGit, rootPath: string) =>
  requireGit(
    context,
    { args: ["rev-parse", "--verify", "HEAD"], rootPath },
    "Git could not read the branch tip.",
  ).pipe(
    Effect.flatMap((output) =>
      requireRevision(output, "Git returned an invalid branch tip."),
    ),
  );

/**
 * Whether the branch tip is this Session's own snapshot, so a retried
 * archive after a crash still reports the commit it made.
 */
const headIsSnapshot = (
  context: SessionGit,
  rootPath: string,
  message: string,
): Effect.Effect<boolean, NodeRuntimeError> =>
  requireGit(
    context,
    { args: ["log", "-1", "--format=%an%x00%ae%x00%s", "HEAD"], rootPath },
    "Git could not read the branch tip.",
  ).pipe(
    Effect.map((line) => line.trimEnd() === `Maia\0maia@localhost\0${message}`),
  );

/**
 * Commits every uncommitted, non-ignored change of a stopped coding Session to
 * its own branch, so archive keeps the work; answers the branch tip.
 */
export const snapshotWorktree = Effect.fn("SessionWorktree.snapshot")(
  function* (
    context: SessionGit,
    input: {
      readonly branch: string;
      readonly excluded: readonly string[];
      readonly message: string;
      readonly rootPath: string;
    },
  ) {
    yield* requireSessionBranch(context, input);
    const status = yield* requireGit(
      context,
      {
        args: [...STATUS_ARGUMENTS, ...worktreePathspec(input.excluded)],
        rootPath: input.rootPath,
      },
      "Git could not read the worktree status.",
    );
    const dirty = status.length > 0;
    if (dirty) yield* commitEverything(context, input);
    const committed =
      dirty || (yield* headIsSnapshot(context, input.rootPath, input.message));
    return {
      branchRevision: yield* branchTip(context, input.rootPath),
      snapshot: committed ? ("committed" as const) : ("clean" as const),
    };
  },
);
