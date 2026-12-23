import { Effect, Option, type Scope } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  type DiffFile,
  exitCode,
  requireGit,
  requireRevision,
  runGit,
  type SessionGit,
} from "../git/index.js";

/** The largest pull request template the Node reads, in bytes. */
export const MAX_TEMPLATE_BYTES = 32 * 1024;

/**
 * Where a repository keeps its pull request template, in the order the code
 * host looks. The Node reads each from HEAD's tree, never from the
 * worktree's files, so a link in the worktree reaches nothing outside it.
 */
export const TEMPLATE_PATHS = [
  ".github/pull_request_template.md",
  ".github/PULL_REQUEST_TEMPLATE.md",
  "pull_request_template.md",
  "PULL_REQUEST_TEMPLATE.md",
  "docs/pull_request_template.md",
  "docs/PULL_REQUEST_TEMPLATE.md",
] as const;

/**
 * A coding Session's worktree as a ship would publish it, read without the
 * network. `tree` is the snapshot a commit would hold, staged through a
 * private index (the files the Project copied in stay out); it equals
 * `headTree` when there is nothing to commit. `remoteRevision` is the branch
 * on the code host as of the last fetch or ship; `ahead` and `behind` count
 * against it, or `ahead` counts the commits no remote-tracking branch holds
 * when the code host has no such branch yet.
 */
export type ShipSnapshot = {
  readonly ahead: number;
  readonly behind: number;
  readonly branch: string;
  readonly files: readonly DiffFile[];
  readonly headRevision: string;
  readonly headTree: string;
  /** HEAD's first parent, which a retry finds its own commit by; none for a root commit. */
  readonly parentRevision?: string;
  /** The remote the Node read the code host from, whose tracking branch a push moves. */
  readonly remote: string;
  readonly remoteRevision?: string;
  /** `owner/name` on github.com; absent for any other code host or none. */
  readonly repository?: string;
  readonly sessionId: string;
  readonly template?: string;
  readonly tree: string;
};

/** An active coding Session's live worktree, on its own branch, and the Git that runs there. */
export type ShipWorktree = {
  readonly branch: string;
  /** The paths a commit leaves out: what the Project copied in and the Skills Maia placed. */
  readonly excluded: Effect.Effect<readonly string[], NodeRuntimeError>;
  readonly git: SessionGit;
  readonly gitDirectory: string;
  readonly rootPath: string;
  readonly workspaceId: string;
};

/**
 * What a ship reads through the Session worktree service: the live worktree,
 * refused when archived or off its branch, and a private index file path,
 * removed when the read's scope closes. The service passes it in, so this
 * module imports none of the service's own files.
 */
export type ShipWorktreeAccess = {
  readonly index: () => Effect.Effect<string, NodeRuntimeError, Scope.Scope>;
  readonly live: (
    sessionId: string,
  ) => Effect.Effect<ShipWorktree, NodeRuntimeError>;
};

export type Live = ShipWorktree;

/** Git's answer as one revision, or the refusal `message` names. */
export const gitRevision = (
  live: Live,
  arguments_: readonly string[],
  message: string,
) =>
  requireGit(
    live.git,
    { args: arguments_, rootPath: live.rootPath },
    message,
  ).pipe(Effect.flatMap((output) => requireRevision(output, message)));

/** A ref's commit, or none when the ref does not exist. */
export const optionalRevision = (live: Live, ref: string) =>
  runGit(live.git, {
    args: ["rev-parse", "--verify", "--quiet", "--end-of-options", ref],
    rootPath: live.rootPath,
  }).pipe(
    Effect.flatMap((result) =>
      exitCode(result) === 0
        ? requireRevision(
            result.stdout,
            "Git returned an invalid revision.",
          ).pipe(Effect.map(Option.some))
        : Effect.succeed(Option.none<string>()),
    ),
  );

export const countCommits = (live: Live, range: readonly string[]) =>
  requireGit(
    live.git,
    { args: ["rev-list", "--count", ...range], rootPath: live.rootPath },
    "Git could not count the commits to push.",
  ).pipe(Effect.map((output) => Number(output.trim())));
