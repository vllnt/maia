import { isAbsolute, join, relative } from "node:path";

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
import { repositoryConfigList, snapshotWorktree } from "./git.js";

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

/** One entry of the repository's own configuration, as Git applies it. */
export type GitConfigEntry = {
  readonly key: string;
  readonly value: string;
};

/** Scopes the repository's Git directory holds; the Node's own `-c` flags are `command`. */
const REPOSITORY_SCOPES = new Set(["local", "worktree"]);

/**
 * The local and worktree entries of `git config --show-scope --null --list`:
 * a scope, then `key\nvalue` (a bare `key` for a value-less boolean).
 */
export const repositoryConfigEntries = (
  output: string,
): readonly GitConfigEntry[] => {
  const fields = output.split("\0");
  return fields.flatMap((scope, index) => {
    if (index % 2 !== 0 || !REPOSITORY_SCOPES.has(scope)) return [];
    const record = fields[index + 1] ?? "";
    const split = record.indexOf("\n");
    return split === -1
      ? [{ key: record, value: "" }]
      : [{ key: record.slice(0, split), value: record.slice(split + 1) }];
  });
};

const URL_USERINFO = /([a-z][a-z\d+.-]*):\/\/([^\s/?#@]*)@/giu;

/**
 * An SSH scheme, possibly at the end of a key such as `url.ssh` (an
 * `insteadOf` base), where the match cannot tell the key from the scheme.
 */
const SSH_SCHEME = /(?:^|[+.])(?:git\+)?ssh(?:\+git)?$/iu;

/**
 * A URL carrying a password (`user:pass@`) under any scheme, or any user
 * name outside SSH (`https://token@`). An SSH user name such as `git@` is
 * not a secret.
 */
const holdsUrlCredential = (text: string): boolean =>
  [...text.matchAll(URL_USERINFO)].some(
    ([, scheme = "", userinfo = ""]) =>
      userinfo.includes(":") || !SSH_SCHEME.test(scheme),
  );

/** A key named for a secret, such as `sendemail.smtppass` or `github.token`. */
const SECRET_KEY =
  /(?:accesskey|api-key|apikey|credentials?|pass|passwd|password|pat|privatekey|pwd|secret|secretkey|token)$/iu;

/**
 * A credential helper Git names by itself (`osxkeychain`, `store`); any
 * other value may carry arguments or a script with a secret.
 */
const NAMED_HELPER = /^[\w.-]*$/u;

/** A URL query parameter that may carry a secret, such as `?private_token=`. */
const SECRET_QUERY =
  /:\/\/[^\s]*[?&][\w.-]*(?:auth|key|pass|pwd|secret|sig|token)[\w.-]*=/iu;

const entryCredential = ({
  key,
  value,
}: GitConfigEntry): string | undefined => {
  if (/^http\.(?:.+\.)?extraheader$/iu.test(key))
    return "an http.extraHeader setting";
  if (
    /^credential\.(?:.+\.)?helper$/iu.test(key) &&
    !NAMED_HELPER.test(value.trim())
  )
    return "a credential helper with arguments or a script";
  if (SECRET_KEY.test(key.slice(key.lastIndexOf(".") + 1)))
    return "a setting named for a secret";
  return holdsUrlCredential(key) ||
    holdsUrlCredential(value) ||
    SECRET_QUERY.test(value)
    ? "a URL with a user name, password or secret query"
    : undefined;
};

/**
 * What credential the configuration holds, named without its value, or
 * nothing: a URL with a password, token or secret query parameter (in any
 * key or value, such as a remote, `pushurl` or `insteadOf` base), an
 * `http.extraHeader`, a credential helper other than a bare name, or a
 * setting named for a secret. It reads the configuration, once per launch.
 */
export const gitConfigCredential = (
  entries: readonly GitConfigEntry[],
): string | undefined =>
  entries.map(entryCredential).find((named) => named !== undefined);

const inside = (parent: string, child: string): boolean => {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== ".." && !path.startsWith("../");
};

const withheld = (record: SessionWorktreeRecord, reason: string) =>
  Effect.logWarning(
    "maia.node.session_git_read_withheld",
    new Map<string, unknown>([
      ["reason", reason],
      ["sessionId", record.sessionId],
    ]),
  ).pipe(Effect.asVoid);

/** Why the worktree's Git metadata stays unreadable, or nothing. */
const withholdReason = Effect.fn("SessionWorktree.gitReadWithholdReason")(
  function* (
    input: SessionWorktreeServiceInput,
    workspaceId: string,
    worktree: {
      readonly gitDirectory: string;
      readonly rootPath: string;
    },
  ) {
    const listed = yield* Effect.result(
      repositoryConfigList(
        gitFor(input, { workspaceId }, worktree.gitDirectory),
        worktree.rootPath,
      ),
    );
    if (listed._tag === "Failure")
      return "Git could not read the repository configuration";
    const credential = gitConfigCredential(
      repositoryConfigEntries(listed.success),
    );
    return credential === undefined
      ? undefined
      : `the repository configuration holds ${credential}`;
  },
);

/**
 * The Git directories a coding worker may read so Git works in its
 * worktree, or nothing, which keeps Git metadata unreadable. The Node grants
 * them for its own live worktree whose Git directory sits inside the common
 * directory, after reading the repository's configuration (includes
 * resolved) and finding no credential. Any doubt withholds them.
 */
const readableGitDirectories = Effect.fn(
  "SessionWorktree.readableGitDirectories",
)(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  const live = yield* Effect.result(
    requireLiveWorktree(input, record.workspaceId),
  );
  if (live._tag === "Failure")
    return yield* withheld(record, "the worktree failed its identity check");
  const worktree = live.success;
  const reason = inside(worktree.gitCommonDirectory, worktree.gitDirectory)
    ? yield* withholdReason(input, record.workspaceId, worktree)
    : "the worktree's Git directory is outside the common directory";
  if (reason !== undefined) return yield* withheld(record, reason);
  return {
    commonDirectory: worktree.gitCommonDirectory,
    gitDirectory: worktree.gitDirectory,
  };
});

/**
 * Prepares each launch of a coding Session: the Project setup it recorded
 * at creation runs once (a failure fails the launch and runs again on
 * resume), then the worker Skills land in the worktree and the Node records them.
 * Answers the Skills this launch injected and the Git directories its worker
 * may read, when the repository's configuration holds no credential.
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
    const gitRead = yield* readableGitDirectories(input, record);
    return gitRead === undefined ? { skills } : { gitRead, skills };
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
