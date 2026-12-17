import type {
  SessionCheckpointListResult,
  SessionCheckpointRewindPreviewResult,
} from "@maiaos/protocol";
import { Effect, type Scope } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

export type Checkpoint = SessionCheckpointListResult["checkpoints"][number];
export type Change = SessionCheckpointRewindPreviewResult["changes"][number];
export type Failing<TValue> = Effect.Effect<TValue, NodeRuntimeError>;

/** Git's answer: its exit code, none when a signal ended it, and what it printed. */
export type CheckpointGitAnswer = {
  readonly exitCode?: number;
  readonly stdout: string;
};

/** A file as a tree holds it: its path, its Git mode and its object. */
export type TreeFile = {
  readonly mode: string;
  readonly oid: string;
  readonly path: string;
};

/**
 * A coding Session's live worktree as checkpoints use it. The worktree
 * service builds it, so this module imports none of the service's files.
 * Checkpoints live in a Node-private store outside the Project's repository
 * that borrows the Project's objects: Git in the worktree writes its new
 * objects there, and the checkpoint refs live there.
 */
export type CheckpointWorktree = {
  /** This view, but Git writes new objects to a scratch folder removed when the caller's scope closes, so the store gets none until `keep`. */
  readonly apart: Effect.Effect<
    CheckpointWorktree,
    NodeRuntimeError,
    Scope.Scope
  >;
  /** The bytes of these worktree paths on disk, counted up to past the ceiling. */
  readonly bytesOf: (paths: readonly string[]) => Failing<number>;
  /** Runs Git in the worktree, against `indexFile` when given; new objects go to the store, or to the scratch folder of a view `apart`. */
  readonly git: (
    arguments_: readonly string[],
    indexFile?: string,
  ) => Failing<CheckpointGitAnswer>;
  /** A private index file, removed when the caller's scope closes. */
  readonly index: Effect.Effect<string, NodeRuntimeError, Scope.Scope>;
  /** The files whose bytes or permissions on disk differ from what checking out their tree entry writes back. */
  readonly inexact: (files: readonly TreeFile[]) => Failing<readonly string[]>;
  /** Moves the objects Git wrote to a view's scratch folder into the store; nothing for the store's own view. */
  readonly keep: Failing<void>;
  /** What a worktree path names on disk, without following a link. */
  readonly pathKind: (
    path: string,
  ) => Effect.Effect<"directory" | "file" | "missing" | "other" | "symlink">;
  /** Makes the store, once, before the Session's first checkpoint. */
  readonly prepare: Failing<void>;
  /** Runs Git in the store, where the checkpoint refs live. */
  readonly refs: (
    arguments_: readonly string[],
  ) => Failing<CheckpointGitAnswer>;
  /** Whether two worktree paths name one entry on disk, as two spellings do on a case-insensitive disk; any error answers no. */
  readonly sameEntry: (left: string, right: string) => Effect.Effect<boolean>;
  /** HEAD, the tree a commit of the worktree would hold, and the paths that differ from HEAD. */
  readonly snapshot: Failing<{
    readonly head: string;
    readonly tree: string;
    readonly uncommitted: readonly string[];
  }>;
  /** Whether the store exists: none before the first checkpoint. */
  readonly stored: Effect.Effect<boolean>;
  /** Fails unless the worktree's folder and Git directories still have the identities the Node registered. */
  readonly unmoved: Failing<void>;
};

export type CheckpointAccess = {
  readonly live: (sessionId: string) => Failing<CheckpointWorktree>;
  /** A turn whose changed and untracked files hold more gets no checkpoint. */
  readonly maximumBytes: number;
};

export const gitFailed = (message: string) =>
  makeNodeRuntimeError("repository_invalid", message);

/** Git's output, or a failure with `message` when it exits other than 0. */
export const answer = (
  answered: Failing<CheckpointGitAnswer>,
  message: string,
) =>
  answered.pipe(
    Effect.flatMap((result) =>
      result.exitCode === 0
        ? Effect.succeed(result.stdout)
        : Effect.fail(gitFailed(message)),
    ),
  );

/** Git in the worktree, against `indexFile` when given; it must exit 0. */
export const required = (
  worktree: CheckpointWorktree,
  request: {
    readonly gitArguments: readonly string[];
    readonly indexFile?: string;
    readonly message: string;
  },
) =>
  answer(
    worktree.git(request.gitArguments, request.indexFile),
    request.message,
  );

/** Git in the store, where the refs live; it must exit 0. */
export const requiredRef = (
  worktree: CheckpointWorktree,
  gitArguments: readonly string[],
  message: string,
) => answer(worktree.refs(gitArguments), message);

/** The NUL-separated paths Git printed. */
export const pathsIn = (output: string): readonly string[] =>
  output.split("\0").filter((path) => path !== "");

/** Splits `items` into runs of at most `size`, so no Git command line grows past the system's limit. */
export const inBatches = <TItem>(
  items: readonly TItem[],
  size: number,
): readonly (readonly TItem[])[] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );
