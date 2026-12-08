import { join } from "node:path";

import {
  type Connection,
  type McpServerSpec,
  SESSION_PERMISSION_MODES,
} from "@maiaos/protocol";

import { mcpServerKey } from "../../mcp-servers/index.js";
import { leasedPortsEnvironment } from "../../port-lease/index.js";
import { MAIA_WORKER_SKILL } from "../../worker-skill/index.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";
import {
  codexGatewayArguments,
  codexGatewayEnvironment,
  type GatewayLaunch,
} from "../gateway/index.js";
import {
  executorSessionMemoryBytes,
  hostAuthorityEnvironment,
} from "../host-authority/index.js";
import {
  WORKER_MCP_SERVER,
  WORKER_MCP_TOOLS,
  type WorkerMcpLaunch,
} from "../worker-mcp/index.js";

import {
  CODEX_CODING_APPROVAL_POLICY,
  CODEX_NEVER_APPROVAL_POLICY,
} from "./approvals/index.js";
import type { CodexSessionLaunch } from "./transport/index.js";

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

const tomlPath = (path: string): string => JSON.stringify(path);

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

/** The shared temporary folder every profile denies as `:slash_tmp`. */
const SLASH_TMP = "/tmp";

const atOrUnder = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(`${folder}/`);

/**
 * The Codex releases, character for character as their handshake names them, whose Linux
 * `/tmp` mask hid a decoy bearer in a runtime folder there. Add one after the
 * Linux decoy check in `session-launch.integration.test.ts` passes on it.
 */
export const CODEX_TEMPORARY_MASK_QUALIFIED: readonly string[] = ["0.172.0"];

/**
 * Whether a Codex release may leave a denial to its `/tmp` mask.
 * @param release Codex's exact release, when known.
 * @returns True for a release the list names.
 */
export const codexTemporaryMaskQualified = (
  release: string | undefined,
): boolean =>
  release !== undefined && CODEX_TEMPORARY_MASK_QUALIFIED.includes(release);

const overlap = (path: string, other: string): boolean =>
  atOrUnder(path, other) || atOrUnder(other, path);

/**
 * The denials a worker profile leaves to Codex's `/tmp` mask. Codex's Linux
 * sandbox seals `/tmp` as an empty folder nothing may write before it masks a
 * denied path, so a denied path inside `/tmp` (a Node whose `XDG_RUNTIME_DIR`
 * is there) has no mount point and bwrap fails the thread
 * (`Can't mkdir parents for /tmp/…`). The mask already hides such a path, so
 * on Linux, for a qualified release, the profile leaves out each denial
 * inside `/tmp` that overlaps no path it names, either way round. Any other
 * case, an unknown release included, keeps every denial.
 * @param input.denials The paths the worker must not read.
 * @param input.named The worktree and every exact path the profile reads or grants.
 * @param input.platform The host the sandbox runs on.
 * @param input.release Codex's exact release, when known.
 * @returns The denials the profile leaves out.
 */
export const codexMaskedDenials = (input: {
  readonly denials: readonly string[];
  readonly named: readonly string[];
  readonly platform: NodeJS.Platform;
  readonly release?: string;
}): readonly string[] =>
  input.platform === "linux" && codexTemporaryMaskQualified(input.release)
    ? input.denials.filter(
        (path) =>
          atOrUnder(path, SLASH_TMP) &&
          !input.named.some((named) => overlap(path, named)),
      )
    : [];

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

/** Every exact path a coding worker's grants name, as its profile lists them. */
export const codexGrantedPaths = (
  grants: CodexWriteGrants,
): readonly string[] => [
  grants.gitConfigFile,
  ...(grants.gitRead === undefined ? [] : gitReadPaths(grants.gitRead)),
  grants.cacheDirectory,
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

/**
 * Codex 0.160 keeps its blocking question tool, which Maia holds for a
 * person, to Plan mode unless this feature is on; without it a coding
 * worker falls back to a non-blocking variant that never reaches anyone.
 */
export const CODEX_WORKER_ENABLED_FEATURES = [
  "default_mode_request_user_input",
] as const;

/**
 * A reading worker, or a coding worker with what its profile grants,
 * whether a person can answer its questions; either with the paths its
 * profile names beside its grants. Its instructions are the worker Skill's,
 * when its launch injected it, and its Agent's.
 */
export type CodexWorkerProfile = {
  readonly instructions?: string;
  readonly sandbox: CodexSandboxPaths;
} & (
  | { readonly access: "read" }
  | {
      readonly access: "write";
      readonly asks: boolean;
      readonly grants: CodexWriteGrants;
    }
);

/**
 * Vendor capabilities a worker never gets: each runs outside the permission
 * profile, reaches the network, or reads other projects' memory.
 */
export const CODEX_WORKER_DISABLED_FEATURES = [
  "apps",
  "browser_use",
  "browser_use_external",
  "computer_use",
  "hooks",
  "image_generation",
  "in_app_browser",
  "memories",
  "multi_agent",
  "plugins",
  "remote_plugin",
  "skill_mcp_dependency_install",
  "tool_suggest",
] as const;

/**
 * Prompt sections a worker cannot use, which Codex re-sends on every model
 * call: the Skills list (the profile denies the home folder holding the
 * user's Skills; a coding worker gets the worker Skill as developer
 * instructions instead), the bundled system Skills, and the multi-agent
 * messages `--disable multi_agent` leaves in. Checked against Codex 0.160,
 * which ignores unknown `skills` keys: re-measure with
 * `codex debug prompt-input` when the qualified version changes.
 */
export const CODEX_WORKER_PROMPT_ARGUMENTS = [
  "-c",
  "skills.include_instructions=false",
  "-c",
  "skills.bundled.enabled=false",
  "-c",
  "agents.enabled=false",
] as const;

/**
 * The worker Skill as developer instructions, under a line naming it, for
 * a Codex Session whose own Skills list cannot show it.
 */
export const CODEX_WORKER_SKILL_INSTRUCTIONS = `# Skill: ${MAIA_WORKER_SKILL.name}\n\n${MAIA_WORKER_SKILL.instructions}`;

/** The instructions a profile carries: each present part, in order. */
export const codexInstructions = (
  parts: readonly (string | undefined)[],
): Pick<CodexWorkerProfile, "instructions"> => {
  const present = parts.filter((part) => part !== undefined);
  return present.length === 0 ? {} : { instructions: present.join("\n\n") };
};

/**
 * Names a coding worker's synced Skills in its instructions, since Codex's
 * own Skills list stays off: that list would also show the person's own
 * Skills. None without synced Skills (D-234).
 */
export const codexSyncedSkillsInstructions = (
  skills: readonly { readonly description?: string; readonly name: string }[],
): string | undefined =>
  skills.length === 0
    ? undefined
    : [
        "# Synced Skills",
        "",
        "Your Maia Node synced these Skills into this worktree. Before a task one of them fits, read its `.agents/skills/<name>/SKILL.md` and follow it.",
        "",
        ...skills.map(({ description, name }) =>
          description === undefined ? `- ${name}` : `- ${name}: ${description}`,
        ),
      ].join("\n");

/** The profile's instructions as developer instructions, replacing the user's own. */
const instructionArguments = (
  profile: Pick<CodexWorkerProfile, "instructions">,
) =>
  profile.instructions === undefined
    ? []
    : ["-c", `developer_instructions=${JSON.stringify(profile.instructions)}`];

const tomlKey = (name: string): string =>
  /^[\w-]+$/u.test(name) ? name : JSON.stringify(name);

/**
 * `mcp_servers={}` merges into the user's table instead of replacing it, so
 * Maia disables each configured server by name.
 */
export const codexWorkerArguments = (
  disabledMcpServers: readonly string[],
  profile: CodexWorkerProfile,
): readonly string[] => [
  ...CODEX_WORKER_DISABLED_FEATURES.flatMap((feature) => [
    "--disable",
    feature,
  ]),
  ...(profile.access === "write" && profile.asks
    ? CODEX_WORKER_ENABLED_FEATURES.flatMap((feature) => ["--enable", feature])
    : []),
  ...(profile.access === "write"
    ? codexWriteProfileArguments(profile.grants, profile.sandbox)
    : codexReadOnlyProfileArguments(profile.sandbox)),
  "-c",
  profile.access === "write" && profile.asks
    ? CODEX_CODING_APPROVAL_POLICY
    : CODEX_NEVER_APPROVAL_POLICY,
  "-c",
  'web_search="disabled"',
  ...CODEX_WORKER_PROMPT_ARGUMENTS,
  ...instructionArguments(profile),
  ...disabledMcpServers.flatMap((name) => [
    "-c",
    `mcp_servers.${tomlKey(name)}.enabled=false`,
  ]),
];

const inheritedKeys = ["HOME", "LANG", "LC_ALL", "PATH", "USER"] as const;

/**
 * The account entries: a vendor account's Maia-managed root, or for a
 * gateway Session its own empty `CODEX_HOME` and the key's variable.
 */
const accountEntries = (input: {
  readonly connection: Pick<Connection, "configRoot">;
  readonly gateway?: { readonly home: string; readonly launch: GatewayLaunch };
}) => {
  if (input.gateway !== undefined)
    return [
      ["CODEX_HOME", input.gateway.home] as const,
      ...codexGatewayEnvironment(input.gateway.launch),
    ];
  return input.connection.configRoot.kind === "maia-managed"
    ? [["CODEX_HOME", input.connection.configRoot.path] as const]
    : [];
};

/** Environment for one Session: explicit account root, private temp, no ambient CODEX_HOME. */
export const codexSessionEnvironment = (input: {
  readonly base: Readonly<NodeJS.ProcessEnv>;
  readonly connection: Pick<Connection, "configRoot">;
  readonly gateway?: { readonly home: string; readonly launch: GatewayLaunch };
  readonly temporaryDirectory: string;
}): NodeJS.ProcessEnv => {
  const inherited = inheritedKeys.flatMap((key) => {
    const value = input.base[key];
    return value === undefined ? [] : [[key, value] as const];
  });
  return Object.fromEntries([
    ...inherited,
    ["TMPDIR", input.temporaryDirectory],
    ...accountEntries(input),
  ]);
};

type SessionPaths = Pick<
  ExecutorSessionActivationInput,
  "nodePrivateRoot" | "sessionId"
>;

export const codexSessionTemporaryDirectory = (
  activation: SessionPaths,
): string =>
  join(
    activation.nodePrivateRoot,
    "harness",
    "codex",
    activation.sessionId,
    "tmp",
  );

/**
 * A coding Session's own cache folder, the one path outside its worktree its
 * worker may write; the Node empties it at launch and removes it when the
 * Session's runtime ends, and never reads it.
 */
export const codexSessionCacheDirectory = (activation: SessionPaths): string =>
  join(
    activation.nodePrivateRoot,
    "harness",
    "codex",
    activation.sessionId,
    "cache",
  );

/**
 * The Node-owned file holding the Git configuration a coding worker's
 * commands read; the worker may read it, not write it.
 */
export const codexSessionGitConfigFile = (activation: SessionPaths): string =>
  join(
    activation.nodePrivateRoot,
    "harness",
    "codex",
    activation.sessionId,
    "gitconfig",
  );

/**
 * The Git configuration a coding worker's commands read instead of the
 * owner's: no global ignore or attributes file, which the profile denies.
 * Workers cannot commit, so it names no identity.
 */
export const CODEX_WORKER_GIT_CONFIG =
  "[core]\n\texcludesFile = /dev/null\n\tattributesFile = /dev/null\n";

/** A gateway Session's own `CODEX_HOME`, kept across resumes. */
export const codexSessionHomeDirectory = (activation: SessionPaths): string =>
  join(
    activation.nodePrivateRoot,
    "harness",
    "codex",
    activation.sessionId,
    "home",
  );

type LaunchInput = {
  readonly activation: ExecutorSessionActivationInput;
  readonly base: Readonly<NodeJS.ProcessEnv>;
  readonly connection: Connection;
  readonly disabledMcpServers: readonly string[];
  readonly executable: string;
  /** Set for a Session on a gateway Connection. */
  readonly gateway?: GatewayLaunch;
  /** Ports the Session already leases, announced as `MAIA_PORTS`. */
  readonly leasedPorts?: readonly number[];
  readonly prefixArguments: readonly string[];
  /** The Session's permission profile; a coding Session's names its grants. */
  readonly profile: CodexWorkerProfile;
  readonly workerMcp?: WorkerMcpLaunch;
};

/** The exact launch allow-list plus `MAIA_PORTS`; never a Session credential (G1). */
const launchEnvironment = (input: LaunchInput): NodeJS.ProcessEnv => ({
  ...codexSessionEnvironment({
    base: input.base,
    connection: input.connection,
    ...(input.gateway === undefined
      ? {}
      : {
          gateway: {
            home: codexSessionHomeDirectory(input.activation),
            launch: input.gateway,
          },
        }),
    temporaryDirectory: codexSessionTemporaryDirectory(input.activation),
  }),
  ...leasedPortsEnvironment(input.leasedPorts ?? []),
});

/**
 * The model a vendor-account Session names, as a `-c` override. The id's
 * narrow alphabet keeps it inert in the TOML string; Codex decides whether
 * the account serves it.
 */
const codexModelArguments = (model: string | undefined): readonly string[] =>
  model === undefined ? [] : ["-c", `model=${JSON.stringify(model)}`];

/**
 * Maia's worker MCP server, required, reading the Session's credential file
 * named in its arguments; no variable passes to it (G1). Codex approves its
 * tools without asking: the Node
 * authorizes each call, and Codex asking too refuses a destructive tool such
 * as `session_stop` under `approval_policy="never"`.
 */
const workerMcpArguments = (
  workerMcp: undefined | WorkerMcpLaunch,
): readonly string[] =>
  workerMcp === undefined
    ? []
    : [
        "-c",
        `mcp_servers.${WORKER_MCP_SERVER}={command=${JSON.stringify(workerMcp.command)},args=${JSON.stringify(workerMcp.args)},enabled=true,required=true,enabled_tools=${JSON.stringify(WORKER_MCP_TOOLS)},default_tools_approval_mode="approve"}`,
      ];

/**
 * The registered MCP servers the Session selected. Each replaces any table
 * of the person's under its key, so nothing of theirs merges in. The person
 * confirmed each server into the registry and the Session selected it, so
 * Codex approves its tools without asking, as for Maia's worker server.
 */
const selectedMcpArguments = (
  servers: readonly McpServerSpec[] = [],
): readonly string[] =>
  servers.flatMap(({ name, transport }) => [
    "-c",
    `mcp_servers.${mcpServerKey(name)}={${
      transport.kind === "stdio"
        ? `command=${JSON.stringify(transport.command)},args=${JSON.stringify(transport.args)}`
        : `url=${JSON.stringify(transport.url)}`
    },enabled=true,default_tools_approval_mode="approve"}`,
  ]);

/**
 * The MCP servers a worker Session may start: Maia's worker server when it
 * runs, and each server the Session selected. Any other server coming up
 * ends the Session.
 */
export const codexAdmittedMcpServers = (
  activation: Pick<ExecutorSessionActivationInput, "executor">,
  worker: boolean,
): ReadonlySet<string> =>
  new Set([
    ...(worker ? [WORKER_MCP_SERVER] : []),
    ...(activation.executor.mcpServers ?? []).map(({ name }) =>
      mcpServerKey(name),
    ),
  ]);

/** Where the thread starts: the Session's start directory, else its root. */
export const codexLaunchDirectory = (
  activation: Pick<
    ExecutorSessionActivationInput,
    "startDirectory" | "workingDirectory"
  >,
): string => activation.startDirectory?.path ?? activation.workingDirectory;

/**
 * Trusts the thread's folder for this launch alone. Codex 0.170 otherwise
 * records trust in its home's `config.toml` when it opens a Git folder with
 * a writable sandbox: for a system-default Connection, the person's own
 * `~/.codex`. With the trust already set by an override, Codex writes
 * nothing; the person's other `projects` entries stay as they are.
 */
const projectTrustArguments = (
  activation: ExecutorSessionActivationInput,
): readonly string[] => [
  "-c",
  `projects={${tomlPath(codexLaunchDirectory(activation))}={trust_level="trusted"}}`,
];

const appServerArguments = (input: LaunchInput): readonly string[] => [
  ...input.prefixArguments,
  "app-server",
  "--stdio",
  ...projectTrustArguments(input.activation),
  ...codexWorkerArguments(input.disabledMcpServers, input.profile),
  ...(input.gateway === undefined
    ? codexModelArguments(input.activation.executor.model)
    : codexGatewayArguments(input.gateway)),
  ...workerMcpArguments(input.workerMcp),
  ...selectedMcpArguments(input.activation.executor.mcpServers),
];

export const codexSessionLaunch = (input: LaunchInput): CodexSessionLaunch => ({
  arguments_: appServerArguments(input),
  environment: launchEnvironment(input),
  executable: input.executable,
  maximumMemoryBytes: executorSessionMemoryBytes(input.activation),
  owner: {
    commandId: input.activation.commandId,
    kind: "codex-session",
    sessionId: input.activation.sessionId,
    workspaceId: input.activation.workspaceId,
  },
  workingDirectory: input.activation.workingDirectory,
});

export type CodexHostApprovalPolicy =
  (typeof SESSION_PERMISSION_MODES)["codex-cli"][number];

/** What a host Session without a named policy gets, so no user config decides it. */
const CODEX_HOST_DEFAULT_APPROVAL_POLICY: CodexHostApprovalPolicy =
  "on-request";

/**
 * The approval policy a host-authority Session starts and resumes with: its
 * persisted one, or `on-request`. Undefined when the persisted value is not
 * one the app-server defines.
 */
export const codexHostApprovalPolicy = (
  activation: Pick<ExecutorSessionActivationInput, "hostAuthority">,
): CodexHostApprovalPolicy | undefined => {
  const permission = activation.hostAuthority?.permission;
  return permission === undefined
    ? CODEX_HOST_DEFAULT_APPROVAL_POLICY
    : SESSION_PERMISSION_MODES["codex-cli"].find((mode) => mode === permission);
};

type CodexHostLaunchInput = {
  readonly activation: ExecutorSessionActivationInput;
  readonly base: Readonly<NodeJS.ProcessEnv>;
  readonly executable: string;
  readonly prefixArguments: readonly string[];
  readonly workerMcp?: WorkerMcpLaunch;
};

const codexHostArguments = (input: CodexHostLaunchInput): string[] => [
  ...input.prefixArguments,
  "app-server",
  "--stdio",
  ...projectTrustArguments(input.activation),
  ...CODEX_WORKER_ENABLED_FEATURES.flatMap((feature) => ["--enable", feature]),
  ...codexModelArguments(input.activation.executor.model),
  ...instructionArguments(
    codexInstructions([
      CODEX_WORKER_SKILL_INSTRUCTIONS,
      input.activation.projectInstructions,
      input.activation.executor.instruction,
    ]),
  ),
  ...workerMcpArguments(input.workerMcp),
];

/**
 * A host-authority app-server: no profile, prompt or worker override, so
 * Codex runs with the user's own configuration plus the model the Session
 * names and the question tool outside Plan mode, whose questions reach a
 * person; as developer instructions, the worker Skill, then its Project's
 * instructions ahead of its Agent's, which replace any the user's own
 * configuration sets, for this launch alone; and, when the
 * launch has one, Maia's worker MCP server reading the Session's own
 * credential file, as a sandboxed Session gets it (G1). Its environment is
 * the host allow-list, which never carries the credential. The thread's
 * sandbox and approval policy ride `thread/start` and `thread/resume`; its
 * folder's trust rides the launch, so Codex never writes it into the user's
 * configuration.
 */
export const codexHostLaunch = (
  input: CodexHostLaunchInput,
): CodexSessionLaunch => ({
  arguments_: codexHostArguments(input),
  environment: hostAuthorityEnvironment(input.base),
  executable: input.executable,
  maximumMemoryBytes: executorSessionMemoryBytes(input.activation),
  owner: {
    commandId: input.activation.commandId,
    kind: "codex-session",
    sessionId: input.activation.sessionId,
    workspaceId: input.activation.workspaceId,
  },
  workingDirectory: input.activation.workingDirectory,
});
