import { join } from "node:path";

import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { SessionWorktreeRecord } from "../storage/index.js";

import {
  derivedCommandId,
  gitFor,
  requireLiveWorktree,
  requireRecord,
  type SessionWorktreeServiceInput,
} from "./context.js";
import { excludedFromGit, injectWorkerSkills } from "./copies.js";
import { snapshotWorktree } from "./git.js";

const setupUnavailable = () =>
  makeNodeRuntimeError(
    "command_not_implemented",
    "This Node does not run Project setup commands: its process manager admits no Project command here. Remove 'setup' from .maia/worktree.json or use a Node that runs them.",
  );

const setupTemporaryDirectory = (
  input: SessionWorktreeServiceInput,
  sessionId: string,
) => {
  const directory = join(
    input.nodePrivateRoot,
    "session-worktrees",
    sessionId,
    "tmp",
  );
  return input.fileSystem
    .makeDirectory(directory, { mode: 0o700, recursive: true })
    .pipe(
      Effect.as(directory),
      Effect.mapError(() =>
        makeNodeRuntimeError(
          "path_invalid",
          "The setup temporary folder cannot be created.",
        ),
      ),
    );
};

const runSetup = Effect.fn("SessionWorktree.runSetup")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  if (input.setup === undefined) return yield* Effect.fail(setupUnavailable());
  const worktree = yield* requireLiveWorktree(input, record.workspaceId);
  yield* input.setup({
    command: record.setupCommand ?? [],
    commandId: derivedCommandId("command_setup", record.sessionId),
    temporaryDirectory: yield* setupTemporaryDirectory(input, record.sessionId),
    worktree: {
      gitCommonDevice: worktree.gitCommonDirectoryIdentity.device,
      gitCommonDirectory: worktree.gitCommonDirectory,
      gitCommonInode: worktree.gitCommonDirectoryIdentity.inode,
      rootDevice: worktree.rootIdentity.device,
      rootInode: worktree.rootIdentity.inode,
      rootPath: worktree.rootPath,
      workspaceId: record.workspaceId,
    },
  });
});

const runPendingSetup = Effect.fn("SessionWorktree.runPendingSetup")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  if (record.setup === "none" || record.setup === "succeeded") return;
  const outcome = yield* Effect.result(runSetup(input, record));
  yield* input.database.sessionWorktrees.recordSetup({
    sessionId: record.sessionId,
    state: outcome._tag === "Success" ? "succeeded" : "failed",
  });
  if (outcome._tag === "Failure") return yield* Effect.fail(outcome.failure);
});

/**
 * Prepares each launch of a coding Session: the Project setup it recorded
 * at creation runs once (a failure fails the launch and runs again on
 * resume), then the worker Skills land in the worktree and the Node records them.
 * Answers the Skills this launch injected.
 */
export const prepareSessionWorktree = Effect.fn("SessionWorktree.prepare")(
  function* (input: SessionWorktreeServiceInput, sessionId: string) {
    const record = yield* requireRecord(input, sessionId);
    if (record.state !== "active")
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The coding Session has its archive already.",
        ),
      );
    yield* runPendingSetup(input, record);
    const skills = yield* injectWorkerSkills(input, record);
    if (record.skills !== undefined)
      yield* input.database.sessionWorktrees.recordSkills({
        sessionId,
        skills,
      });
    return { skills };
  },
);

/** Commits a stopped coding Session's uncommitted work to its branch. */
export const snapshotSessionWorktree = Effect.fn("SessionWorktree.snapshot")(
  function* (
    input: SessionWorktreeServiceInput,
    record: SessionWorktreeRecord,
  ) {
    const worktree = yield* requireLiveWorktree(input, record.workspaceId);
    const git = gitFor(
      input,
      { workspaceId: record.workspaceId },
      worktree.gitDirectory,
    );
    return yield* snapshotWorktree(git, {
      branch: record.branch,
      excluded: yield* excludedFromGit(git, worktree.rootPath, record),
      message: `Maia: archive Session ${record.sessionId}`,
      rootPath: worktree.rootPath,
    });
  },
);
