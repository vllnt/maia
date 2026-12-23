import { dirname, resolve } from "node:path";

import {
  type Connection,
  type McpServerSpec,
  SESSION_PERMISSION_MODES,
} from "@maiaos/protocol";

import { mcpServerKey } from "../../../mcp-servers/index.js";
import { leasedPortsEnvironment } from "../../../port-lease/index.js";
import type { ExecutorSessionActivationInput } from "../../conversation/index.js";
import {
  codexGatewayArguments,
  type GatewayLaunch,
} from "../../gateway/index.js";
import {
  executorSessionMemoryBytes,
  hostAuthorityEnvironment,
} from "../../host-authority/index.js";
import {
  WORKER_MCP_SERVER,
  WORKER_MCP_TOOLS,
  type WorkerMcpLaunch,
} from "../../worker-mcp/index.js";
import type { CodexSessionLaunch } from "../transport/index.js";

import {
  codexSessionEnvironment,
  codexSessionHomeDirectory,
  codexSessionTemporaryDirectory,
} from "./environment.js";
import { tomlPath } from "./sandbox.js";
import {
  CODEX_WORKER_ENABLED_FEATURES,
  CODEX_WORKER_SKILL_INSTRUCTIONS,
  codexInstructions,
  codexWorkerArguments,
  type CodexWorkerProfile,
  instructionArguments,
} from "./worker.js";
export {
  CODEX_WORKER_GIT_CONFIG,
  codexSessionCacheDirectory,
  codexSessionEnvironment,
  codexSessionGitConfigFile,
  codexSessionHomeDirectory,
  codexSessionTemporaryDirectory,
} from "./environment.js";
export {
  codexProgramReads,
  codexReadOnlyProfileArguments,
  type CodexSandboxPaths,
  codexWorkerCommandEnvironment,
  type CodexWriteGrants,
  codexWriteProfileArguments,
  GIT_COMMON_READ_ENTRIES,
  type GitReadGrant,
  MACOS_OPENSSL_CONFIG,
} from "./sandbox.js";
export {
  CODEX_WORKER_DISABLED_FEATURES,
  CODEX_WORKER_ENABLED_FEATURES,
  CODEX_WORKER_PROMPT_ARGUMENTS,
  CODEX_WORKER_SKILL_INSTRUCTIONS,
  codexInstructions,
  codexSyncedSkillsInstructions,
  codexWorkerArguments,
  type CodexWorkerProfile,
} from "./worker.js";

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
  /** The folders the launch marks untrusted (see `codexUntrustedFolders`). */
  readonly untrustedFolders: readonly string[];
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

/** A folder and each folder above it, nearest first. */
const folderAndAncestors = (folder: string): readonly string[] =>
  dirname(folder) === folder
    ? [folder]
    : [folder, ...folderAndAncestors(dirname(folder))];

/**
 * The folders a worker launch marks untrusted: each spelling of its start
 * folder, as given and where it lies, and every folder above one. Codex
 * 0.172 takes a folder's trust from its own entry, else from a trusted
 * folder above it or its repository's main checkout, and applies each
 * `.codex/config.toml` from the start folder up to the repository's root
 * that way. An entry of a folder's own wins, so each of these folders gets
 * one.
 */
export const codexUntrustedFolders = (
  spellings: readonly string[],
): readonly string[] => [
  ...new Set(spellings.flatMap((path) => folderAndAncestors(resolve(path)))),
];

/**
 * Sets the thread's folder's trust for this launch alone. Codex 0.170
 * otherwise records trust in its home's `config.toml` when it opens a Git
 * folder with a writable sandbox: for a system-default Connection, the
 * person's own `~/.codex`. With the trust already set by an override, Codex
 * writes nothing; the person's other `projects` entries stay as they are.
 * A sandboxed worker's folders are `untrusted`, so Codex applies no
 * `.codex/config.toml` the repository carries; a host-authority Session's is
 * `trusted`, as the person's own Codex would treat it.
 */
const projectTrustArguments = (
  folders: readonly string[],
  level: "trusted" | "untrusted",
): readonly string[] => [
  "-c",
  `projects={${folders.map((folder) => `${tomlPath(folder)}={trust_level="${level}"}`).join(",")}}`,
];

const appServerArguments = (input: LaunchInput): readonly string[] => [
  ...input.prefixArguments,
  "app-server",
  "--stdio",
  ...projectTrustArguments(input.untrustedFolders, "untrusted"),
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
  ...projectTrustArguments([codexLaunchDirectory(input.activation)], "trusted"),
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
