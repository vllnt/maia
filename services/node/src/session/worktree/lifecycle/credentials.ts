import { join } from "node:path";

import { Effect, type FileSystem } from "effect";

import type { SessionWorktreeRecord } from "../../storage/index.js";
import {
  gitFor,
  requireLiveWorktree,
  type SessionWorktreeServiceInput,
} from "../context/index.js";
import { isInside, pathKind } from "../files/index.js";
import {
  configFileList,
  repositoryConfigList,
  type SessionGit,
} from "../git/index.js";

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
export const readableGitDirectories = Effect.fn(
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
