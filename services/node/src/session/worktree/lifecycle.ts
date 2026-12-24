import { join } from "node:path";

import { Effect, type FileSystem, Ref } from "effect";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { SessionSkill, SessionSkills } from "../../skills-sync/index.js";
import type {
  SessionWorktreeRecord,
  SessionWorktreeTeardown,
} from "../storage/index.js";

import { readSessionWorktreeConfig } from "./config/index.js";
import { sessionWorktreePolicy } from "./config/index.js";
import {
  checkoutOf,
  derivedCommandId,
  gitFor,
  requireLiveWorktree,
  requireRecord,
  type SessionWorktreeServiceInput,
} from "./context/index.js";
import {
  excludedFromGit,
  injectSyncedSkills,
  injectWorkerSkills,
} from "./copies/index.js";
import { isInside, pathKind } from "./files/index.js";
import {
  configFileList,
  repositoryConfigList,
  type SessionGit,
  snapshotWorktree,
} from "./git/index.js";
import {
  type ProjectScriptRole,
  readSetupScript,
  type SessionWorktreeSetupInput,
  type SetupScript,
} from "./setup/index.js";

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

/** A Project script as a person reviews it: its command and the files it names. */
type ScriptView = Pick<SetupScript, "command" | "files">;

/**
 * The Project's scripts for a Session: its setup, with the one digest a
 * person confirms, and its teardown and dev command when the Project names
 * them. Without either, the digest is the setup script's own; without a
 * dev command, the digest equals the setup and teardown digest from before
 * dev commands existed, so earlier confirmations stay confirmed.
 */
export type ProjectScripts = {
  readonly dev?: ScriptView;
  readonly script: SetupScript;
  readonly teardown?: ScriptView;
};

/** The commands the Project names beside its setup, none without a setup. */
export type ProjectCommands = {
  readonly dev?: readonly string[];
  readonly teardown?: readonly string[];
};

/** What a person reviews before the script runs. */
export type SetupReview = ProjectScripts & {
  /** Whether the Project's confirmed digest matches this script. */
  readonly approved: boolean;
  /** The digest the Project has confirmed now, none before any; a confirmation replaces that digest. */
  readonly previousDigest?: string;
  readonly sourceWorkspaceId: string;
};

/** What a person's confirmation records. */
export type SetupApproval = {
  readonly actorId: string;
  readonly commandId: string;
  /** The Project's confirmed digest when the person previewed; a different one now refuses the confirmation. */
  readonly previousDigest?: string;
  readonly requestDigest: string;
  readonly sessionId: string;
  readonly setupDigest: string;
};

/**
 * The teardown and dev commands the Project names now, read from its
 * checkout as the setup command was at creation. A Session without a setup
 * has neither.
 */
export const readProjectCommands = Effect.fn(
  "SessionWorktree.readProjectCommands",
)(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  if (record.setupCommand === undefined) return {} satisfies ProjectCommands;
  const checkout = yield* checkoutOf(input, record.sourceWorkspaceId);
  const { dev, teardown } = yield* readSessionWorktreeConfig(checkout.rootPath);
  return {
    ...(dev === undefined ? {} : { dev }),
    ...(teardown === undefined ? {} : { teardown }),
  } satisfies ProjectCommands;
});

type BesideSetup = "dev" | "teardown";

/** One script beside the setup, as a person reviews it, or none. */
const scriptView = (
  input: SessionWorktreeServiceInput,
  rootPath: string,
  {
    command,
    role,
  }: { readonly command?: readonly string[]; readonly role: BesideSetup },
): Effect.Effect<Partial<Record<BesideSetup, ScriptView>>, NodeRuntimeError> =>
  command === undefined
    ? Effect.succeed({})
    : readSetupScript(input.fileSystem, { command, role, rootPath }).pipe(
        Effect.map((script) => ({
          [role]: { command: script.command, files: script.files },
        })),
      );

/**
 * The scripts the Session's worktree would run, read where they would run:
 * the setup command recorded at creation and the commands given. The one
 * digest covers them all; with none beside the setup, the digest is the
 * setup's own.
 */
export const readProjectScripts = Effect.fn(
  "SessionWorktree.readProjectScripts",
)(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
  commands: ProjectCommands,
) {
  const { rootPath } = yield* requireLiveWorktree(input, record.workspaceId);
  const setup = yield* readSetupScript(input.fileSystem, {
    command: record.setupCommand ?? [],
    rootPath,
  });
  const beside = {
    ...(yield* scriptView(input, rootPath, {
      ...(commands.dev === undefined ? {} : { command: commands.dev }),
      role: "dev",
    })),
    ...(yield* scriptView(input, rootPath, {
      ...(commands.teardown === undefined
        ? {}
        : { command: commands.teardown }),
      role: "teardown",
    })),
  };
  if (beside.dev === undefined && beside.teardown === undefined)
    return { script: setup } satisfies ProjectScripts;
  const digest = hash(
    canonicalJson({ command: setup.command, files: setup.files, ...beside }),
  );
  return { script: { ...setup, digest }, ...beside } satisfies ProjectScripts;
});

const readScripts = (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) =>
  readProjectCommands(input, record).pipe(
    Effect.flatMap((commands) => readProjectScripts(input, record, commands)),
  );

const noSetup = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "The Session's Project has no setup script to confirm.",
  );

const setupRan = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Project setup script already ran for this Session.",
  );

/**
 * The Session's scripts and whether a person has confirmed these exact
 * scripts for its Project. After its setup ran, a Session still previews
 * while its Project names a teardown, so a person can confirm a changed
 * teardown before the Node removes the worktree.
 */
export const reviewSessionSetup = Effect.fn("SessionWorktree.reviewSetup")(
  function* (input: SessionWorktreeServiceInput, sessionId: string) {
    const record = yield* requireRecord(input, sessionId);
    if (record.setup === "none") return yield* Effect.fail(noSetup());
    const scripts = yield* readScripts(input, record);
    if (record.setup === "succeeded" && scripts.teardown === undefined)
      return yield* Effect.fail(setupRan());
    const previousDigest =
      yield* input.database.sessionWorktrees.readSetupApproval(
        record.sourceWorkspaceId,
      );
    return {
      ...scripts,
      approved: previousDigest === scripts.script.digest,
      ...(previousDigest === undefined ? {} : { previousDigest }),
      sourceWorkspaceId: record.sourceWorkspaceId,
    } satisfies SetupReview;
  },
);

/**
 * Before the script runs, the Project must have confirmed this exact script.
 * A new or changed one waits and the Session's setup stays pending. Answers
 * the script that passed, whose digest the Session's setup result records.
 */
const requireSetupConfirmed = Effect.fn(
  "SessionWorktree.requireSetupConfirmed",
)(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  const { script } = yield* readScripts(input, record);
  const confirmed = yield* input.database.sessionWorktrees.readSetupApproval(
    record.sourceWorkspaceId,
  );
  if (confirmed !== script.digest)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "The Project setup script, or its teardown script, is new or changed and waits for a person's confirmation: preview it with session.setup.preview and confirm it with session.setup.confirm, then start the Session again.",
      ),
    );
  return script;
});

/** Records the confirmation of the script the worktree holds now; a script that changed since the preview fails. */
export const approveSessionSetup = Effect.fn("SessionWorktree.approveSetup")(
  function* (input: SessionWorktreeServiceInput, approval: SetupApproval) {
    const review = yield* reviewSessionSetup(input, approval.sessionId);
    if (review.script.digest !== approval.setupDigest)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The setup script changed since its preview.",
          true,
        ),
      );
    return yield* input.database.sessionWorktrees.approveSetup({
      ...approval,
      sourceWorkspaceId: review.sourceWorkspaceId,
    });
  },
);

/** One entry of the repository's own configuration, as Git applies it. */
export type GitConfigEntry = {
  readonly key: string;
  readonly value: string;
};

/** Scopes the repository's Git directory holds; the Node's own `-c` flags are `command`. */
const REPOSITORY_SCOPES = new Set(["local", "worktree"]);

/** One `key\nvalue` record of `git config --null --list` (a bare `key` for a value-less boolean). */
const configRecord = (record: string): GitConfigEntry => {
  const split = record.indexOf("\n");
  return split === -1
    ? { key: record, value: "" }
    : { key: record.slice(0, split), value: record.slice(split + 1) };
};

/**
 * The local and worktree entries of `git config --show-scope --null --list`:
 * a scope, then a record.
 */
export const repositoryConfigEntries = (
  output: string,
): readonly GitConfigEntry[] => {
  const fields = output.split("\0");
  return fields.flatMap((scope, index) =>
    index % 2 !== 0 || !REPOSITORY_SCOPES.has(scope)
      ? []
      : [configRecord(fields[index + 1] ?? "")],
  );
};

/** The entries of `git config --file <file> --null --list`: one record each. */
export const configFileEntries = (output: string): readonly GitConfigEntry[] =>
  output
    .split("\0")
    .filter((record) => record !== "")
    .map(configRecord);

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

/** `include.path` and `includeIf.<condition>.path`: a file Git may read when the condition holds. */
const INCLUDE_KEY = /^include(?:if\..+)?\.path$/iu;

/**
 * Why one configuration file keeps the Git directory unreadable, or nothing:
 * it names a file to include, which Git applies on another branch or in
 * another worktree, or it holds a credential.
 */
export const configFileReason = (
  entries: readonly GitConfigEntry[],
): string | undefined => {
  if (entries.some(({ key }) => INCLUDE_KEY.test(key)))
    return "a Git configuration file includes another file";
  const credential = gitConfigCredential(entries);
  return credential === undefined
    ? undefined
    : `a Git configuration file holds ${credential}`;
};

/** What the scan of a common Git directory reads: Git, the file system and where to run. */
type CommonConfigScan = {
  readonly commonDirectory: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly git: SessionGit;
  readonly rootPath: string;
};

/**
 * The configuration files a worktree of the repository may read: the shared
 * one, the main worktree's own, and one per linked worktree. Fails when
 * reading the folder of linked worktrees fails.
 */
const configFilesOf = (scan: CommonConfigScan) =>
  Effect.gen(function* () {
    const folder = join(scan.commonDirectory, "worktrees");
    const kind = yield* pathKind(folder);
    const linked =
      kind === "missing" ? [] : yield* scan.fileSystem.readDirectory(folder);
    return [
      join(scan.commonDirectory, "config"),
      join(scan.commonDirectory, "config.worktree"),
      ...linked.map((name) => join(folder, name, "config.worktree")),
    ];
  });

const fileWithholdReason = Effect.fn(
  "SessionWorktree.configFileWithholdReason",
)(function* (scan: CommonConfigScan, file: string) {
  const kind = yield* pathKind(file);
  if (kind !== "file")
    return kind === "missing"
      ? undefined
      : "a Git configuration file is not a plain file";
  const listed = yield* Effect.result(
    configFileList(scan.git, { file, rootPath: scan.rootPath }),
  );
  return listed._tag === "Failure"
    ? "Git could not read a configuration file"
    : configFileReason(configFileEntries(listed.success));
});

/**
 * Why the common Git directory stays unreadable, or nothing. A worker or
 * setup script that reads the directory reads every file in it, beyond the
 * configuration Git applies to its own worktree, so the scan covers the
 * other files that hold configuration: an include (which may apply on
 * another branch), a submodule's Git directory (`modules`), the main
 * worktree's `config.worktree` and each linked worktree's. Any doubt
 * withholds. A reason never holds a configuration value.
 */
const commonConfigWithholdReason = Effect.fn(
  "SessionWorktree.commonConfigWithholdReason",
)(function* (scan: CommonConfigScan) {
  if ((yield* pathKind(join(scan.commonDirectory, "modules"))) !== "missing")
    return "the repository has submodules";
  const files = yield* Effect.result(configFilesOf(scan));
  if (files._tag === "Failure")
    return "the Git directory's configuration files cannot be listed";
  const reasons = yield* Effect.forEach(files.success, (file) =>
    fileWithholdReason(scan, file),
  );
  return reasons.find((reason) => reason !== undefined);
});

const withheld = (record: SessionWorktreeRecord, reason: string) =>
  Effect.logWarning(
    "maia.node.session_git_read_withheld",
    new Map<string, unknown>([
      ["reason", reason],
      ["sessionId", record.sessionId],
    ]),
  ).pipe(Effect.asVoid);

/**
 * Why the worktree's Git metadata stays unreadable, or nothing: the
 * configuration Git applies to the worktree, then the rest of the common
 * directory, which a reader sees whole.
 */
const withholdReason = Effect.fn("SessionWorktree.gitReadWithholdReason")(
  function* (
    input: SessionWorktreeServiceInput,
    workspaceId: string,
    worktree: {
      readonly gitCommonDirectory: string;
      readonly gitDirectory: string;
      readonly rootPath: string;
    },
  ) {
    const git = gitFor(input, { workspaceId }, worktree.gitDirectory);
    const listed = yield* Effect.result(
      repositoryConfigList(git, worktree.rootPath),
    );
    if (listed._tag === "Failure")
      return "Git could not read the repository configuration";
    const credential = gitConfigCredential(
      repositoryConfigEntries(listed.success),
    );
    if (credential !== undefined)
      return `the repository configuration holds ${credential}`;
    return yield* commonConfigWithholdReason({
      commonDirectory: worktree.gitCommonDirectory,
      fileSystem: input.fileSystem,
      git,
      rootPath: worktree.rootPath,
    });
  },
);

/**
 * The Git directories a coding worker may read so Git works in its
 * worktree, or nothing, which keeps Git metadata unreadable. The Node grants
 * them for its own live worktree whose Git directory sits inside the common
 * directory, after reading the repository's configuration (includes
 * resolved) and scanning the common directory's other configuration files
 * and submodules, and finding no credential or include. Any doubt withholds
 * them.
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
  const reason = isInside(worktree.gitCommonDirectory, worktree.gitDirectory)
    ? yield* withholdReason(input, record.workspaceId, worktree)
    : "the worktree's Git directory is outside the common directory";
  if (reason !== undefined) return yield* withheld(record, reason);
  return {
    commonDirectory: worktree.gitCommonDirectory,
    gitDirectory: worktree.gitDirectory,
  };
});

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

/** A teardown's outcome, with the words of its reason for the log alone. */
type Outcome = Omit<SessionWorktreeTeardown, "sessionId"> & {
  readonly reason?: string;
};

const UNCONFIRMED =
  "The Project's setup and teardown scripts are new or changed and wait for a person's confirmation (session.setup.preview, then session.setup.confirm), so the teardown did not run.";

const skipped = (
  reasonCode: "unconfirmed" | "unreadable",
  reason: string,
): Outcome => ({ reason, reasonCode, state: "skipped" });

/** Runs a confirmed teardown and answers how it ended; `digest` names the confirmed scripts. */
const runTeardown = Effect.fn("SessionWorktree.runTeardown")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
  confirmed: { readonly command: readonly string[]; readonly digest: string },
) {
  const spawned = yield* Ref.make(false);
  const ran = yield* Effect.result(
    runProjectScript(input, record, {
      command: confirmed.command,
      onSpawn: Ref.set(spawned, true),
      role: "teardown",
    }),
  );
  const launched = yield* Ref.get(spawned);
  return {
    ...(ran._tag === "Failure"
      ? {
          reason: ran.failure.message,
          reasonCode:
            ran.failure.code === "deadline_exceeded"
              ? ("timed_out" as const)
              : ("script_failed" as const),
        }
      : {}),
    state: ran._tag === "Failure" ? "failed" : "succeeded",
    ...(launched ? { teardownDigest: confirmed.digest } : {}),
  } satisfies Outcome;
});

/**
 * Runs the teardown of a confirmed Project script pair and answers how it
 * ended, or nothing when the Project names no teardown. A new or changed
 * script, or one the Node cannot read, never runs: the Node skips it and
 * names the reason.
 */
const attempt = Effect.fn("SessionWorktree.teardownAttempt")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  const commands = yield* Effect.result(readProjectCommands(input, record));
  if (commands._tag === "Failure")
    return skipped("unreadable", commands.failure.message);
  const command = commands.success.teardown;
  if (command === undefined) return;
  const scripts = yield* Effect.result(
    readProjectScripts(input, record, commands.success),
  );
  if (scripts._tag === "Failure")
    return skipped("unreadable", scripts.failure.message);
  const { digest } = scripts.success.script;
  const approved = yield* input.database.sessionWorktrees.readSetupApproval(
    record.sourceWorkspaceId,
  );
  if (approved !== digest) return skipped("unconfirmed", UNCONFIRMED);
  return yield* runTeardown(input, record, { command, digest });
});

const reported = (record: SessionWorktreeRecord, outcome: Outcome) =>
  outcome.state === "succeeded"
    ? Effect.void
    : Effect.logWarning(
        `maia.node.session_worktree_teardown_${outcome.state}`,
        new Map<string, unknown>([
          ["reason", outcome.reason ?? ""],
          ["reasonCode", outcome.reasonCode ?? ""],
          ["sessionId", record.sessionId],
        ]),
      );

const teardownOnce = Effect.fn("SessionWorktree.teardown")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  if (record.setupCommand === undefined) return;
  if (yield* input.database.sessionWorktrees.teardownRecorded(record.sessionId))
    return;
  const outcome = yield* attempt(input, record);
  if (outcome === undefined) return;
  yield* input.database.sessionWorktrees.recordTeardown({
    ...outcome,
    sessionId: record.sessionId,
  });
  yield* reported(record, outcome);
});

/**
 * The Project's teardown, once, right before the Node removes a Session's
 * worktree. It never fails the removal: a failed or skipped teardown is
 * journaled as `session.teardown.completed` with its reason code and logged
 * with its reason, and
 * the removal goes on. Leased ports are not held for it; they end when the
 * Session stops.
 */
export const teardownBeforeRemoval = (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
): Effect.Effect<void> =>
  teardownOnce(input, record).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        "maia.node.session_worktree_teardown_unrecorded",
        new Map<string, unknown>([
          ["code", error.code],
          ["sessionId", record.sessionId],
        ]),
      ),
    ),
  );

const refused = (message: string) =>
  Effect.fail(makeNodeRuntimeError("configuration_invalid", message));

const NO_DEV =
  "The Session's Project names no dev command: add a 'dev' command beside 'setup' in .maia/worktree.json, have a person confirm it with session.setup.preview and session.setup.confirm, then start a new Session.";

const NOT_SET_UP =
  "The Session's setup has not run under a person's confirmation: confirm it with session.setup.preview and session.setup.confirm, then start the Session.";

const CHANGED =
  "The Project's dev command, or a script its setup, teardown or dev command names, changed since this Session's setup ran under a person's confirmation: start a new Session.";

/** The variables a preview server listens by. */
const HOST_VARIABLE = "HOST";
const PORT_VARIABLE = "PORT";

/**
 * The Project's dev command, while every script the Session's setup ran
 * under still matches the digest it recorded. A new or changed script
 * refuses with the next step.
 */
const confirmedDevelopmentCommand = Effect.fn(
  "SessionWorktree.confirmedDevCommand",
)(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  const commands = yield* readProjectCommands(input, record);
  if (commands.dev === undefined) return yield* refused(NO_DEV);
  const ran = yield* input.database.sessionWorktrees.readSetupRunDigest(
    record.sessionId,
  );
  if (record.setup !== "succeeded" || ran === undefined)
    return yield* refused(NOT_SET_UP);
  const { script } = yield* readProjectScripts(input, record, commands);
  if (script.digest !== ran) return yield* refused(CHANGED);
  return commands.dev;
});

/**
 * Starts the Session's preview server in its worktree, in the caller's
 * scope: the Project's confirmed dev command, run in the contained runner
 * with `PORT` and `HOST=127.0.0.1`.
 */
export const startSessionPreviewServer = Effect.fn(
  "SessionWorktree.startPreviewServer",
)(function* (
  input: SessionWorktreeServiceInput,
  sessionId: string,
  port: number,
) {
  const record = yield* requireRecord(input, sessionId);
  if (record.state !== "active")
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "The coding Session has its archive already.",
      ),
    );
  const command = yield* confirmedDevelopmentCommand(input, record);
  if (input.serve === undefined)
    return yield* refused("This Node runs no dev server.");
  const run = yield* projectScriptInput(input, record, {
    command,
    environment: {
      [HOST_VARIABLE]: "127.0.0.1",
      [PORT_VARIABLE]: String(port),
    },
    onSpawn: Effect.void,
    role: "dev",
  });
  return yield* input.serve(run);
});
