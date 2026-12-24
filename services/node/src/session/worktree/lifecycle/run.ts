import { Effect, Ref } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type {
  SessionSkill,
  SessionSkills,
} from "../../../skills-sync/index.js";
import type { SessionWorktreeRecord } from "../../storage/index.js";
import { sessionWorktreePolicy } from "../config/index.js";
import {
  derivedCommandId,
  gitFor,
  requireLiveWorktree,
  requireRecord,
  type SessionWorktreeServiceInput,
} from "../context/index.js";
import {
  excludedFromGit,
  injectSyncedSkills,
  injectWorkerSkills,
} from "../copies/index.js";
import { snapshotWorktree } from "../git/index.js";
import type {
  ProjectScriptRole,
  SessionWorktreeSetupInput,
} from "../setup/index.js";

import { readableGitDirectories } from "./credentials.js";
import { requireSetupConfirmed, setupTemporaryDirectory } from "./scripts.js";

/** One run of a Project script: which one, its command, and what runs once its process exists. */
export type ProjectScriptRun = {
  readonly command: readonly string[];
  /** Variables the command gets beside the Node's own. */
  readonly environment?: Readonly<Record<string, string>>;
  readonly onSpawn: Effect.Effect<void>;
  readonly role: ProjectScriptRole;
};

/** A teardown sees the worktree without write access, under its own shorter time limit. */
const TEARDOWN_RUN = {
  readOnlyWorktree: true,
  role: "teardown",
  wallTimeMilliseconds: sessionWorktreePolicy.teardownWallTimeMilliseconds,
} as const;

/**
 * What the contained runner gets for one of the Session's Project scripts.
 * The script sees the repository's Git directory where a worker may read it:
 * a credential in the repository's configuration keeps the directory out of
 * the sandbox. A teardown sees the worktree without write access and cannot
 * change the work the removal keeps. `onSpawn` runs once the command's
 * process exists.
 */
export const projectScriptInput = Effect.fn(
  "SessionWorktree.projectScriptInput",
)(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
  run: ProjectScriptRun,
) {
  const worktree = yield* requireLiveWorktree(input, record.workspaceId);
  const gitRead = yield* readableGitDirectories(input, record);
  return {
    command: run.command,
    commandId: derivedCommandId(`command_${run.role}`, record.sessionId),
    ...(run.environment === undefined ? {} : { environment: run.environment }),
    gitCommonReadable: gitRead !== undefined,
    onSpawn: run.onSpawn,
    ...(run.role === "setup" ? {} : { role: run.role }),
    ...(run.role === "teardown" ? TEARDOWN_RUN : {}),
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
  } satisfies SessionWorktreeSetupInput;
});

/** Runs one of the Session's Project scripts in the contained runner, until it exits. */
export const runProjectScript = (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
  run: ProjectScriptRun,
): Effect.Effect<void, NodeRuntimeError> =>
  projectScriptInput(input, record, run).pipe(Effect.flatMap(input.setup));

const runPendingSetup = Effect.fn("SessionWorktree.runPendingSetup")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  if (record.setup === "none" || record.setup === "succeeded") return;
  // A refusal here leaves the setup pending: the script has not run.
  const script = yield* requireSetupConfirmed(input, record);
  const spawned = yield* Ref.make(false);
  const outcome = yield* Effect.result(
    runProjectScript(input, record, {
      command: record.setupCommand ?? [],
      onSpawn: Ref.set(spawned, true),
      role: "setup",
    }),
  );
  // A setup refused before its process existed ran nothing: it records no digest.
  const launched = yield* Ref.get(spawned);
  yield* input.database.sessionWorktrees.recordSetup({
    sessionId: record.sessionId,
    ...(launched ? { setupDigest: script.digest } : {}),
    state: outcome._tag === "Success" ? "succeeded" : "failed",
  });
  if (outcome._tag === "Failure") return yield* Effect.fail(outcome.failure);
});

/**
 * The synced Skills in the worktree, none asked for none; a worktree the
 * Node cannot write keeps every one out.
 */
const syncedSkillsOf = (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
  skills: readonly SessionSkill[] | undefined,
): Effect.Effect<{ readonly synced?: SessionSkills }> =>
  skills === undefined
    ? Effect.succeed({})
    : injectSyncedSkills(input, record, skills).pipe(
        Effect.map((synced) => ({ synced })),
        Effect.catch((error) =>
          Effect.logWarning(error.message).pipe(
            Effect.as({
              synced: {
                delivered: [],
                skipped: skills.map(({ key, name }) => ({
                  key,
                  name,
                  reason: "unreadable" as const,
                })),
              },
            }),
          ),
        ),
      );

/**
 * Prepares each launch of a coding Session: the Project setup it recorded
 * at creation runs once (a failure fails the launch and runs again on
 * resume), then the worker Skills land in the worktree and the Node records them.
 * Answers the Skills this launch injected and the Git directories its worker
 * may read, when no credential or include is in the way.
 */
export const prepareSessionWorktree = Effect.fn("SessionWorktree.prepare")(
  function* (
    input: SessionWorktreeServiceInput,
    sessionId: string,
    syncedSkills?: readonly SessionSkill[],
  ) {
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
    const synced = yield* syncedSkillsOf(input, record, syncedSkills);
    const gitRead = yield* readableGitDirectories(input, record);
    return {
      ...(gitRead === undefined ? {} : { gitRead }),
      skills,
      ...synced,
    };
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
