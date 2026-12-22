import { dirname } from "node:path";

import type {
  CanUseTool,
  HookCallback,
  Options,
} from "@anthropic-ai/claude-agent-sdk";
import { APPROVAL_TTL_MILLISECONDS } from "@maiaos/protocol";

import { sessionTemporaryRoot } from "../../../runtime/session-temporary/index.js";
import type { ExecutorSessionActivationInput } from "../../conversation/index.js";
import type { GatewayLaunch } from "../../gateway/index.js";
import type { WorkerMcpLaunch } from "../../worker-mcp/index.js";
import { PROC_ENVIRON_ALLOWS } from "../sandbox/index.js";

import { claudeSessionTemporaryDirectory } from "./environment.js";
import type { ClaudeWorkerPlugin } from "./plugin.js";

/**
 * Where people and mounted volumes keep their files: denied whatever `HOME`
 * says, so a worker never reads another checkout or account root there.
 */
const USER_ROOTS = ["/Users", "/home", "/root", "/Volumes", "/mnt", "/media"];

/**
 * What a coding worker's Bash never reads: the user's roots, the Node's state,
 * every Session's temporary folder (its own is re-allowed), the Node's read
 * denials and the folders around its worktree.
 */
const sandboxReadDenials = (input: {
  readonly activation: ExecutorSessionActivationInput;
  readonly home?: string;
  readonly readDenials?: readonly string[];
  readonly temporaryRoots?: readonly string[];
}): string[] => [
  ...new Set([
    ...(input.home === undefined ? [] : [input.home]),
    ...USER_ROOTS,
    input.activation.nodePrivateRoot,
    sessionTemporaryRoot(input.activation.runtimeDirectory),
    ...(input.temporaryRoots ?? []),
    ...(input.readDenials ?? []),
    dirname(input.activation.workingDirectory),
    dirname(dirname(input.activation.workingDirectory)),
  ]),
];

/** The endpoint variables a coding worker's Bash never sees. */
const SANDBOX_DENIED_VARIABLES = [
  { mode: "deny", name: "ANTHROPIC_AUTH_TOKEN" },
  { mode: "deny", name: "ANTHROPIC_BASE_URL" },
] as const;

/**
 * The Bash sandbox of a coding worker: commands write to the worktree and the
 * Session's private temp and nowhere else, cannot read or write the Node's
 * private files even inside the worktree, cannot read the user's home, the
 * Node's state (other accounts' roots), sibling Sessions' temporary folders
 * or sibling worktrees, never see a
 * gateway's bearer token (`ANTHROPIC_AUTH_TOKEN`) or the endpoint's base URL
 * (`ANTHROPIC_BASE_URL`), reach no network, and can
 * never run outside the sandbox. Claude's own tools stay under the
 * PreToolUse guard instead.
 */
type WorkerSandboxInput = {
  readonly activation: ExecutorSessionActivationInput;
  readonly home?: string;
  /** Re-allow the per-process environment files (see `PROC_ENVIRON_ALLOWS`) and pin Claude's own procfs. */
  readonly procEnvironMitigation?: boolean;
  readonly readDenials?: readonly string[];
  /** The root of every Session's temporary folder, as named and where it lies. */
  readonly temporaryRoots?: readonly string[];
};

/** Where a coding worker's commands read and write; the Node's private files stay denied both ways. */
const workerFilesystem = (input: WorkerSandboxInput) => {
  const worktree = input.activation.workingDirectory;
  const temporary = claudeSessionTemporaryDirectory(input.activation);
  return {
    allowRead: [
      worktree,
      temporary,
      ...(input.procEnvironMitigation === true ? PROC_ENVIRON_ALLOWS : []),
    ],
    allowWrite: [worktree, temporary],
    denyRead: sandboxReadDenials(input),
    ...(input.readDenials === undefined
      ? {}
      : { denyWrite: [...input.readDenials] }),
  };
};

export const claudeWorkerSandbox = (
  input: WorkerSandboxInput,
): NonNullable<Options["sandbox"]> => ({
  allowUnsandboxedCommands: false,
  autoAllowBashIfSandboxed: true,
  credentials: { envVars: [...SANDBOX_DENIED_VARIABLES] },
  ...(input.procEnvironMitigation === true
    ? { enableWeakerNestedSandbox: false }
    : {}),
  enabled: true,
  failIfUnavailable: true,
  filesystem: workerFilesystem(input),
  network: { allowedDomains: [] },
});

type SandboxInput = Pick<
  ClaudeSessionOptionsInput,
  | "activation"
  | "environment"
  | "procEnvironMitigation"
  | "readDenials"
  | "temporaryRoots"
>;

/** A coding worker's Bash runs in its sandbox; a reading worker has no Bash. */
const sandboxFor = (input: SandboxInput): Pick<Options, "sandbox"> => {
  if (input.activation.access !== "write") return {};
  const home = input.environment.HOME;
  return {
    sandbox: claudeWorkerSandbox({
      activation: input.activation,
      ...(home === undefined ? {} : { home }),
      ...(input.procEnvironMitigation === true
        ? { procEnvironMitigation: true }
        : {}),
      ...(input.readDenials === undefined
        ? {}
        : { readDenials: input.readDenials }),
      ...(input.temporaryRoots === undefined
        ? {}
        : { temporaryRoots: input.temporaryRoots }),
    }),
  };
};

/** The endpoint a worker on a `cli-config` account takes from the user's Claude settings. */
export type ClaudeWorkerEndpoint = {
  readonly apiKeyHelper: string;
  readonly baseUrl: string;
};

/**
 * The settings file of a worker on a `cli-config` account: the CLI's base
 * URL and key helper, and a coding worker's sandbox. The Agent SDK takes a
 * settings file or an inline sandbox, never both, so the sandbox moves into
 * the file. Maia copies no hook, permission, MCP server or other `env` entry.
 */
export const claudeEndpointSettings = (
  input: SandboxInput & { readonly endpoint: ClaudeWorkerEndpoint },
): string =>
  JSON.stringify({
    apiKeyHelper: input.endpoint.apiKeyHelper,
    env: { ["ANTHROPIC_BASE_URL"]: input.endpoint.baseUrl },
    ...sandboxFor(input),
  });

/** A worker's settings: Maia's file on a `cli-config` account, else its inline sandbox, if any. */
export const settingsFor = (
  input: SandboxInput & Pick<ClaudeSessionOptionsInput, "settingsFile">,
): Pick<Options, "sandbox" | "settings"> =>
  input.settingsFile === undefined
    ? sandboxFor(input)
    : { settings: input.settingsFile };

/**
 * The guard waits for a person at most for an approval's lifetime, then
 * denies; the hook's own deadline stays beyond that, so Claude never treats
 * a waiting guard as a failed hook.
 */
export const GUARD_TIMEOUT_SECONDS = APPROVAL_TTL_MILLISECONDS / 1000 + 60;

/**
 * Maia's Claude worker profiles: no filesystem settings or external MCP. A
 * reading worker gets Read, Grep and Glob; a coding worker also gets the
 * editors and Bash in its sandbox, and the Skill tool for the Skills of
 * Maia's worker plugin when it has one. The PreToolUse guard confines each
 * call to the worktree.
 */
export type ClaudeSessionOptionsInput = {
  readonly activation: ExecutorSessionActivationInput;
  /**
   * With questions on, Claude enables AskUserQuestion when a permission
   * callback exists. The callback refuses every tool: the guard decides.
   */
  readonly canUseTool?: CanUseTool;
  readonly environment: Record<string, string>;
  readonly executable: string;
  /** A gateway Session's launch, which carries its model itself. */
  readonly gateway?: GatewayLaunch;
  readonly guard: HookCallback;
  /** Whether the coding sandbox re-allows the per-process environment files; see `procEnvironMitigation`. */
  readonly procEnvironMitigation?: boolean;
  /** A coding worker with a person to answer also gets AskUserQuestion. */
  readonly questions?: boolean;
  /** The Node's read denials, as named and where they lie. */
  readonly readDenials?: readonly string[];
  /** The repository's own instruction files, read by the Node; Claude loads no project settings. */
  readonly repositoryInstructions?: string;
  readonly sessionUuid: string;
  /** The file `claudeEndpointSettings` filled, for a worker on a `cli-config` account. */
  readonly settingsFile?: string;
  readonly spawn: NonNullable<Options["spawnClaudeCodeProcess"]>;
  /** The root of every Session's temporary folder, as named and where it lies, which a coding worker's Bash never reads. */
  readonly temporaryRoots?: readonly string[];
  readonly workerMcp?: WorkerMcpLaunch;
  /** Maia's worker Skill plugin folder and the Skills it carries. */
  readonly workerPlugin?: ClaudeWorkerPlugin;
};
