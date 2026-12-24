import { Effect } from "effect";

import type { GitNetworkAccess } from "../../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import { exitCode, requireGit, runGit } from "../git/index.js";

import {
  gitRevision,
  type Live,
  type ShipSnapshot,
  type ShipWorktreeAccess,
} from "./access.js";
import { readShipSnapshot } from "./reading.js";
export type {
  ShipSnapshot,
  ShipWorktree,
  ShipWorktreeAccess,
} from "./access.js";
export { readShipSnapshot } from "./reading.js";

const branchMoved = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Session's branch moved since the ship preview; preview it again.",
    true,
  );

/**
 * A ship's commit as Git writes it: the author, no hook and no signature.
 * `landed` runs once the branch holds the commit, before any follow-up
 * step that can still fail.
 */
type ShipCommit = {
  readonly author: { readonly email: string; readonly name: string };
  readonly headRevision: string;
  readonly landed: Effect.Effect<void>;
  readonly message: string;
  readonly sessionId: string;
  readonly tree: string;
};

const commitTree = (live: Live, commit: ShipCommit) =>
  gitRevision(
    live,
    [
      "-c",
      `user.name=${commit.author.name}`,
      "-c",
      `user.email=${commit.author.email}`,
      "-c",
      "commit.gpgsign=false",
      "commit-tree",
      commit.tree,
      "-p",
      commit.headRevision,
      "-m",
      commit.message,
    ],
    "Git could not commit the worktree snapshot.",
  );

/**
 * Commits the previewed tree on top of the previewed head and moves the
 * Session's branch with a compare-and-set, so a change since the preview
 * commits nothing. Once the branch moved, `landed` runs; the worktree's own
 * index then reads the new head; the files on disk stay as they are.
 */
export const commitShip = Effect.fn("SessionShip.commit")(function* (
  access: ShipWorktreeAccess,
  commit: ShipCommit,
) {
  const live = yield* access.live(commit.sessionId);
  const revision = yield* commitTree(live, commit);
  const moved = yield* runGit(live.git, {
    args: [
      "update-ref",
      `refs/heads/${live.branch}`,
      revision,
      commit.headRevision,
    ],
    rootPath: live.rootPath,
  });
  if (exitCode(moved) !== 0) return yield* Effect.fail(branchMoved());
  yield* commit.landed;
  yield* requireGit(
    live.git,
    { args: ["read-tree", "HEAD"], rootPath: live.rootPath },
    "Git could not refresh the worktree index after the commit.",
  );
  return revision;
});

/** `git push --porcelain` names a rejected ref with `[rejected]`; the code host's branch moved past ours. */
const REJECTED = /^!\t.*\[rejected\]/mu;

const pushRejected = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The code host's branch has commits this Session's branch lacks; bring them in, then preview the ship again.",
  );

const pushFailed = () =>
  makeNodeRuntimeError(
    "repository_unavailable",
    "The push failed: the code host refused it or the Node could not reach it. Run gh auth status as the user the Node runs as, then preview the ship again.",
    true,
  );

/** A ship's push; `landed` runs once the code host holds the branch, before the Node records its tracking branch. */
type ShipPush = {
  readonly landed: Effect.Effect<void>;
  readonly network: GitNetworkAccess;
  readonly remote: string;
  readonly repository: string;
  readonly revision: string;
  readonly sessionId: string;
};

/** The push itself: one commit to the branch's own name, never forced, no hook. */
const pushRevision = (live: Live, push: ShipPush) =>
  runGit(live.git, {
    args: [
      "push",
      "--porcelain",
      "--no-verify",
      `${push.network.origin}/${push.repository}.git`,
      `${push.revision}:refs/heads/${live.branch}`,
    ],
    network: push.network,
    rootPath: live.rootPath,
  }).pipe(
    Effect.mapError(pushFailed),
    Effect.flatMap((result) =>
      exitCode(result) === 0
        ? Effect.void
        : Effect.fail(
            REJECTED.test(result.stdout) ? pushRejected() : pushFailed(),
          ),
    ),
  );

/**
 * Pushes the Session's branch to github.com over HTTPS, then records the
 * code host's new tip as the remote-tracking branch. The credential is the
 * host's `gh` sign-in, which `gh` hands to Git through the one credential
 * helper the Node names; the Node never reads a token.
 */
export const pushShip = Effect.fn("SessionShip.push")(function* (
  access: ShipWorktreeAccess,
  push: ShipPush,
) {
  const live = yield* access.live(push.sessionId);
  yield* pushRevision(live, push);
  yield* push.landed;
  yield* requireGit(
    live.git,
    {
      args: [
        "update-ref",
        `refs/remotes/${push.remote}/${live.branch}`,
        push.revision,
      ],
      rootPath: live.rootPath,
    },
    "Git could not record the pushed branch.",
  );
});

export type SessionShipGit = {
  readonly commit: (
    commit: ShipCommit,
  ) => Effect.Effect<string, NodeRuntimeError>;
  readonly push: (push: ShipPush) => Effect.Effect<void, NodeRuntimeError>;
  readonly read: (
    sessionId: string,
  ) => Effect.Effect<ShipSnapshot, NodeRuntimeError>;
};

/** A ship's Git over the Session worktree service's resources. */
export const makeSessionShipGit = (
  access: ShipWorktreeAccess,
): SessionShipGit => ({
  commit: (commit) => commitShip(access, commit),
  push: (push) => pushShip(access, push),
  read: (sessionId) => readShipSnapshot(access, sessionId),
});
