import { join } from "node:path";

/**
 * Paths every worker profile names beside its grants. The Node's runtime
 * directory and the Maia auth file stay unreadable even beneath a granted
 * folder (a Project at the home folder): Codex's sandbox enforces this
 * itself, because Maia's Linux process host cannot add Landlock filesystem
 * rules to a Codex tree. On Linux the profile also lets Codex read its own
 * program, which its sandbox starts again inside bubblewrap.
 */
export type CodexSandboxPaths = {
  readonly denials: readonly string[];
  readonly reads: readonly string[];
};

const CODEX_NPM_PACKAGE = "/node_modules/@openai/codex/";

/**
 * What a Linux profile must let Codex read to run its own sandbox: Codex
 * 0.157 starts its program again inside bubblewrap and does not add it to a
 * profile that denies the root. The npm package's launcher runs the native
 * program from its platform package in the same `@openai` scope folder, so
 * the profile grants that folder; any other approved executable is the
 * program.
 */
export const codexProgramReads = (
  executable: string,
  platform: NodeJS.Platform,
): readonly string[] => {
  if (platform !== "linux") return [];
  const at = executable.lastIndexOf(CODEX_NPM_PACKAGE);
  return [
    at === -1 ? executable : `${executable.slice(0, at)}/node_modules/@openai`,
  ];
};

export const tomlPath = (path: string): string => JSON.stringify(path);

/**
 * What every worker profile starts with: no path but the system files a
 * command needs to run. On macOS, Codex 0.170's `:minimal` also lets a
 * command write the shared `/tmp`, even marked "read", so the profile denies
 * it by name.
 */
const BASE_ENTRIES = [
  '":root"="deny"',
  '":minimal"="read"',
  '":slash_tmp"="deny"',
] as const;

const sandboxEntries = (sandbox: CodexSandboxPaths): readonly string[] => [
  ...BASE_ENTRIES,
  ...sandbox.reads.map((path) => `${tomlPath(path)}="read"`),
  ...sandbox.denials.map((path) => `${tomlPath(path)}="deny"`),
];

/**
 * Maia's first worker profile, verified against decoys: Codex may read the
 * worktree but not other folders, sibling account roots or credentials, and
 * the profile blocks writes and network.
 */
export const codexReadOnlyProfileArguments = (
  sandbox: CodexSandboxPaths,
): readonly string[] => [
  "-c",
  'permissions.maia-read.extends=":read-only"',
  "-c",
  `permissions.maia-read.filesystem={${[
    ...sandboxEntries(sandbox),
    '":workspace_roots"={"."="read"}',
  ].join(",")}}`,
  "-c",
  'default_permissions="maia-read"',
  "-c",
  "mcp_servers={}",
];

/** The worktree's own Git directory and the repository's common one. */
export type GitReadGrant = {
  readonly commonDirectory: string;
  readonly gitDirectory: string;
};

/** What a coding worker's profile grants beyond its worktree. */
export type CodexWriteGrants = {
  /** The Session's own cache folder: the one writable path outside the worktree. */
  readonly cacheDirectory: string;
  /** The Node-owned Git configuration its commands read. */
  readonly gitConfigFile: string;
  /** Git metadata to read, when the repository's config holds no credential. */
  readonly gitRead?: GitReadGrant;
  readonly platform: NodeJS.Platform;
};

/**
 * Node's OpenSSL reads this file at startup on macOS; without it `node`
 * cannot start inside the profile.
 */
export const MACOS_OPENSSL_CONFIG = "/System/Library/OpenSSL/openssl.cnf";

/**
 * What Git reads from the common directory for a linked worktree's status,
 * diff and log. Hooks, logs, submodules and the other worktrees' folders
 * stay denied.
 */
export const GIT_COMMON_READ_ENTRIES = [
  "HEAD",
  "config",
  "info",
  "objects",
  "packed-refs",
  "refs",
  "shallow",
] as const;

const gitReadPaths = (grant: GitReadGrant): readonly string[] => [
  grant.gitDirectory,
  ...GIT_COMMON_READ_ENTRIES.map((entry) => join(grant.commonDirectory, entry)),
];

const writeFilesystem = (
  grants: CodexWriteGrants,
  sandbox: CodexSandboxPaths,
): string =>
  [
    ...sandboxEntries(sandbox),
    ...(grants.platform === "darwin"
      ? [`${tomlPath(MACOS_OPENSSL_CONFIG)}="read"`]
      : []),
    `${tomlPath(grants.gitConfigFile)}="read"`,
    ...(grants.gitRead === undefined
      ? []
      : gitReadPaths(grants.gitRead).map((path) => `${tomlPath(path)}="read"`)),
    `${tomlPath(grants.cacheDirectory)}="write"`,
    '":workspace_roots"={"."="write"}',
  ].join(",");

/**
 * Where a coding worker's commands find Git's configuration, their temporary
 * folder and macOS's `xcrun` cache instead of the owner's home folder and the
 * shared temporary folders, all denied: the temporary files go in the
 * Session's own cache folder. Codex sets them on the commands it runs in the
 * profile, not on itself, so its own Git outside the profile never reads a
 * file the worker can write.
 */
export const codexWorkerCommandEnvironment = (
  grants: CodexWriteGrants,
): Readonly<Record<string, string>> =>
  Object.fromEntries([
    ["GIT_CONFIG_GLOBAL", grants.gitConfigFile],
    ["GIT_CONFIG_NOSYSTEM", "1"],
    ["TMPDIR", grants.cacheDirectory],
    ...(grants.platform === "darwin"
      ? [["xcrun_db", join(grants.cacheDirectory, "xcrun_db")] as const]
      : []),
  ]);

/**
 * Maia's coding worker profile, verified against the same decoys: the
 * reading profile with the worktree writable, plus the system file Node
 * reads at startup, the Node's Git configuration and, when the Node allows
 * it, the Git metadata, all for reading, and the Session's own cache folder
 * for writing. Codex still cannot read or write other folders, sibling
 * worktrees, account roots or credentials, and the network stays off.
 */
export const codexWriteProfileArguments = (
  grants: CodexWriteGrants,
  sandbox: CodexSandboxPaths,
): readonly string[] => [
  "-c",
  'permissions.maia-write.extends=":read-only"',
  "-c",
  `permissions.maia-write.filesystem={${writeFilesystem(grants, sandbox)}}`,
  "-c",
  'default_permissions="maia-write"',
  "-c",
  "mcp_servers={}",
  ...Object.entries(codexWorkerCommandEnvironment(grants)).flatMap(
    ([name, value]) => [
      "-c",
      `shell_environment_policy.set.${name}=${JSON.stringify(value)}`,
    ],
  ),
];
