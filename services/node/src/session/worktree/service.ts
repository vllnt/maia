import type {
  SessionDiffParameters,
  SessionDiffResult,
  SessionGitStatusParameters,
  SessionGitStatusResult,
  SessionSetupConfirmResult,
  WorkspaceBranchesListParameters,
  WorkspaceBranchesListResult,
  WorkspaceCodeHostShowParameters,
  WorkspaceCodeHostShowResult,
} from "@maiaos/protocol";
import { Duration, Effect, Schedule, type Scope } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { SessionSkill, SessionSkills } from "../../skills-sync/index.js";
import type {
  CreateSessionWorktree,
  InjectedSkill,
  SessionArchiveSnapshot,
  SessionWorktreeRecord,
} from "../storage/index.js";

import {
  checkpointStorePath,
  dropCheckpointStore,
  makeSessionCheckpoints,
  type SessionCheckpoints,
} from "./checkpoint/index.js";
import {
  requireLiveWorktree,
  type SessionWorktreeServiceInput,
} from "./context.js";
import {
  type CodingSessionParameters,
  createSessionWorktree,
  sessionCheckpoint,
} from "./create.js";
import {
  checkpointAccess,
  diffSessionWorktree,
  listWorkspaceBranches,
  sessionGitStatus,
  shipWorktreeAccess,
  showWorkspaceCodeHost,
} from "./diff.js";
import {
  approveSessionSetup,
  prepareSessionWorktree,
  reviewSessionSetup,
  type SetupApproval,
  type SetupReview,
  snapshotSessionWorktree,
  startSessionPreviewServer,
  teardownBeforeRemoval,
} from "./lifecycle.js";
import { sessionWorktreePolicy } from "./policy.js";
import { discardUnownedWorktree, pruneAfter, pruneDue } from "./prune.js";
import type { ContainedProcess } from "./setup.js";
import { makeSessionShipGit, type SessionShipGit } from "./ship-git.js";

/** The Node-owned lifecycle of coding Session worktrees. */
export type SessionWorktreeService = {
  /**
   * Records a person's confirmation of the Session's setup script for its
   * Project; refused when the script changed since the preview.
   */
  readonly approveSetup: (
    approval: SetupApproval,
  ) => Effect.Effect<SessionSetupConfirmResult, NodeRuntimeError>;
  /** The branches of a Workspace's checkout, a base for a new worktree; never fetches. */
  readonly branches: (
    parameters: WorkspaceBranchesListParameters,
  ) => Effect.Effect<WorkspaceBranchesListResult, NodeRuntimeError>;
  /**
   * The commit a fork of the coding Session starts from, its branch tip,
   * read without entering the Session's worktree.
   */
  readonly checkpoint: (
    sessionId: string,
  ) => Effect.Effect<string, NodeRuntimeError>;
  /** The Session's file checkpoints, one per ended turn, and the rewind to one. */
  readonly checkpoints: SessionCheckpoints;
  /**
   * Creates the worktree Workspace a coding Session will run in; its receipts
   * name `actorId`, the operator when absent.
   */
  /** The code host a Workspace's checkout pushes to, from its remotes; never contacts it. */
  readonly codeHost: (
    parameters: WorkspaceCodeHostShowParameters,
  ) => Effect.Effect<WorkspaceCodeHostShowResult, NodeRuntimeError>;
  readonly create: (
    parameters: CodingSessionParameters,
    actorId?: string,
  ) => Effect.Effect<CreateSessionWorktree, NodeRuntimeError>;
  readonly diff: (
    parameters: SessionDiffParameters,
  ) => Effect.Effect<SessionDiffResult, NodeRuntimeError>;
  /** Removes a created worktree that no Session came to own; a failure stays in the log. */
  readonly discard: (workspaceId: string) => Effect.Effect<void>;
  /** A coding Session's worktree as Git sees it now; it writes nothing. */
  readonly gitStatus: (
    parameters: SessionGitStatusParameters,
  ) => Effect.Effect<SessionGitStatusResult, NodeRuntimeError>;
  /** Revalidate the Session's owned worktree before disclosing its path. */
  readonly path: (
    workspaceId: string,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
  /**
   * Before each launch: the one-time Project setup, then the worker Skills
   * and any synced Skills, answering the Skills injected, the synced Skills
   * written and kept out, and the Git directories the worker may read,
   * absent when the Node withholds them.
   */
  readonly prepare: (
    sessionId: string,
    syncedSkills?: readonly SessionSkill[],
  ) => Effect.Effect<
    {
      readonly gitRead?: {
        readonly commonDirectory: string;
        readonly gitDirectory: string;
      };
      readonly skills: readonly InjectedSkill[];
      readonly synced?: SessionSkills;
    },
    NodeRuntimeError
  >;
  readonly pruneAfter: Effect.Effect<string>;
  /** Removes archived worktrees whose delay has passed; answers the count. */
  readonly pruneDue: Effect.Effect<number>;
  /** The Session's setup script and whether its Project has confirmed it. */
  readonly reviewSetup: (
    sessionId: string,
  ) => Effect.Effect<SetupReview, NodeRuntimeError>;
  /** The pruning sweep, forever, for the Node's lifetime scope. */
  readonly runPruning: Effect.Effect<never>;
  /**
   * Publishing a Session's work: read what a ship would send, commit the
   * previewed snapshot under the Session's permit, push the branch to its
   * code host.
   */
  readonly ship: SessionShipGit;
  /** Commits a stopped coding Session's uncommitted work to its branch, under its permit. */
  readonly snapshot: (
    record: SessionWorktreeRecord,
  ) => Effect.Effect<SessionArchiveSnapshot, NodeRuntimeError>;
  /**
   * Starts the Session's confirmed dev server on `port` in the caller's
   * scope, which stops it when it closes.
   */
  readonly startPreviewServer: (
    sessionId: string,
    port: number,
  ) => Effect.Effect<ContainedProcess, NodeRuntimeError, Scope.Scope>;
};

/** Drops the Session's checkpoints with its worktree; a failure stays in the log. */
const dropLogged = (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
): Effect.Effect<void> =>
  dropCheckpointStore(
    input.fileSystem,
    checkpointStorePath(input.nodePrivateRoot, record.sessionId),
  ).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        "maia.node.session_checkpoint_drop_failed",
        new Map<string, unknown>([
          ["code", error.code],
          ["sessionId", record.sessionId],
        ]),
      ),
    ),
  );

/** The sweep that runs each Project's teardown and drops its checkpoints, then removes the worktree. */
const pruneDueWithTeardown = (
  input: SessionWorktreeServiceInput,
  checkpoints: SessionCheckpoints,
): Effect.Effect<number> =>
  pruneDue(input, (record) =>
    teardownBeforeRemoval(input, record).pipe(
      Effect.andThen(dropLogged(input, record)),
      Effect.andThen(checkpoints.forget(record.sessionId)),
    ),
  );

const runPruning = (
  input: SessionWorktreeServiceInput,
  checkpoints: SessionCheckpoints,
): Effect.Effect<never> =>
  pruneDueWithTeardown(input, checkpoints).pipe(
    Effect.repeat(
      Schedule.spaced(
        Duration.millis(
          input.pruneIntervalMilliseconds ??
            sessionWorktreePolicy.pruneIntervalMilliseconds,
        ),
      ),
    ),
    Effect.andThen(Effect.never),
  );

/** Discards an unowned worktree; a failure stays in the log. */
const discardLogged = (
  input: SessionWorktreeServiceInput,
  workspaceId: string,
): Effect.Effect<void> =>
  discardUnownedWorktree(input, workspaceId).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        "maia.node.session_worktree_discard_failed",
        new Map<string, unknown>([
          ["code", error.code],
          ["workspaceId", workspaceId],
        ]),
      ),
    ),
  );

/** The worktree's root path, or nothing once Git no longer finds its repository. */
const livePath = (input: SessionWorktreeServiceInput, workspaceId: string) =>
  requireLiveWorktree(input, workspaceId).pipe(
    Effect.map(({ rootPath }) => rootPath),
    Effect.catchIf(
      (error) => error.code === "repository_invalid",
      () => Effect.undefined,
    ),
  );

/** Ship and archive commits under the Session's permit, so none lands during a checkpoint or a rewind. */
const underPermit = (
  input: SessionWorktreeServiceInput,
  checkpoints: SessionCheckpoints,
): Pick<SessionWorktreeService, "ship" | "snapshot"> => {
  const ship = makeSessionShipGit(shipWorktreeAccess(input));
  return {
    ship: {
      ...ship,
      commit: (commit) =>
        checkpoints.exclusive(commit.sessionId, ship.commit(commit)),
    },
    snapshot: (record) =>
      checkpoints.exclusive(
        record.sessionId,
        snapshotSessionWorktree(input, record),
      ),
  };
};

export const makeSessionWorktreeService = (
  input: SessionWorktreeServiceInput,
): SessionWorktreeService => {
  const checkpoints = makeSessionCheckpoints(checkpointAccess(input));
  return {
    approveSetup: (approval) => approveSessionSetup(input, approval),
    branches: (parameters) => listWorkspaceBranches(input, parameters),
    checkpoint: (sessionId) => sessionCheckpoint(input, sessionId),
    checkpoints,
    codeHost: (parameters) => showWorkspaceCodeHost(input, parameters),
    create: (parameters, actorId) =>
      createSessionWorktree(input, parameters, actorId),
    diff: (parameters) => diffSessionWorktree(input, parameters),
    discard: (workspaceId) => discardLogged(input, workspaceId),
    gitStatus: (parameters) => sessionGitStatus(input, parameters),
    path: (workspaceId) => livePath(input, workspaceId),
    prepare: (sessionId, syncedSkills) =>
      prepareSessionWorktree(input, sessionId, syncedSkills),
    pruneAfter: pruneAfter(input),
    pruneDue: pruneDueWithTeardown(input, checkpoints),
    reviewSetup: (sessionId) => reviewSessionSetup(input, sessionId),
    runPruning: runPruning(input, checkpoints),
    startPreviewServer: (sessionId, port) =>
      startSessionPreviewServer(input, sessionId, port),
    ...underPermit(input, checkpoints),
  };
};
