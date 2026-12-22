import { join } from "node:path";

import type { SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { type Connection, SESSION_EFFORT_LEVELS } from "@maiaos/protocol";

import { leasedPortsEnvironment } from "../../../port-lease/index.js";
import {
  type ProcessResourceLaunchRequest,
  type ProcessResourceOwner,
  processResourcePolicy,
} from "../../../runtime/process/resource/contract/index.js";
import { sessionTemporaryDirectory } from "../../../runtime/session-temporary/index.js";
import type {
  ExecutorEffort,
  ExecutorSessionActivationInput,
} from "../../conversation/index.js";
import {
  claudeGatewayEnvironment,
  type GatewayLaunch,
} from "../../gateway/index.js";
import { executorSessionMemoryBytes } from "../../host-authority/index.js";

const inheritedKeys = ["HOME", "LANG", "LC_ALL", "PATH", "USER"] as const;

/** Variables the SDK itself adds to identify an SDK-driven Claude process. */
export const sdkKeys: ReadonlySet<string> = new Set([
  "CLAUDE_AGENT_SDK_CLIENT_APP",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SDK_READS_SESSION_STATE",
]);

/** The Session's own temporary folder, beside the profile's runtime directory. */
export const claudeSessionTemporaryDirectory = (
  activation: Pick<
    ExecutorSessionActivationInput,
    "runtimeDirectory" | "sessionId"
  >,
): string => sessionTemporaryDirectory(activation);

/**
 * Whether Claude reopens a recorded conversation. A resume that no turn ever
 * reached has none on disk, so Claude opens a new one under the same id.
 */
export const reopensConversation = ({
  request,
}: Pick<ExecutorSessionActivationInput, "request">): boolean =>
  request.kind === "resume" && request.empty !== true;

/** A gateway Session keeps Claude's state in its own Maia-managed root. */
export const claudeSessionConfigDirectory = (
  activation: Pick<
    ExecutorSessionActivationInput,
    "nodePrivateRoot" | "sessionId"
  >,
): string =>
  join(
    activation.nodePrivateRoot,
    "harness",
    "claude",
    activation.sessionId,
    "config",
  );

/**
 * A worker's settings file on a `cli-config` account, beside the gateway's
 * config folder in the Node's private state: mode 0600, removed when the
 * Session ends. The coding sandbox denies the whole private root, and a
 * reading worker's file tools stay in its worktree.
 */
export const claudeSessionSettingsFile = (
  activation: Pick<
    ExecutorSessionActivationInput,
    "nodePrivateRoot" | "sessionId"
  >,
): string =>
  join(
    activation.nodePrivateRoot,
    "harness",
    "claude",
    activation.sessionId,
    "settings.json",
  );

const accountEntries = (input: {
  readonly activation: ExecutorSessionActivationInput;
  readonly connection: Connection;
  readonly gateway?: GatewayLaunch;
}) => {
  if (input.gateway !== undefined)
    return [
      ["CLAUDE_CONFIG_DIR", claudeSessionConfigDirectory(input.activation)],
      ...claudeGatewayEnvironment(input.gateway),
    ] as const;
  return input.connection.configRoot.kind === "maia-managed"
    ? [["CLAUDE_CONFIG_DIR", input.connection.configRoot.path] as const]
    : [];
};

/**
 * Environment the SDK passes on to Claude: explicit account root, private
 * temp, no ambient API key, no auto-update inside a worker. A gateway
 * Session adds its base URL, token and model, and nothing else.
 */
export const claudeSessionEnvironment = (input: {
  readonly activation: ExecutorSessionActivationInput;
  readonly base: Readonly<NodeJS.ProcessEnv>;
  readonly clientApp: string;
  readonly connection: Connection;
  readonly gateway?: GatewayLaunch;
  /** Ports the Session already leases, announced as `MAIA_PORTS`. */
  readonly leasedPorts?: readonly number[];
}): Record<string, string> =>
  Object.fromEntries([
    ...Object.entries(leasedPortsEnvironment(input.leasedPorts ?? [])),
    ...inheritedKeys.flatMap((key) => {
      const value = input.base[key];
      return value === undefined ? [] : [[key, value] as const];
    }),
    ["CLAUDE_AGENT_SDK_CLIENT_APP", input.clientApp],
    ["DISABLE_AUTOUPDATER", "1"],
    ["TMPDIR", claudeSessionTemporaryDirectory(input.activation)],
    ...accountEntries(input),
  ]);

/** The level Claude Code's `--effort` defines, or none: the Node never maps one level to another. */
export const claudeEffort = (effort: ExecutorEffort | undefined) =>
  SESSION_EFFORT_LEVELS["claude-code"].find((level) => level === effort);

/** Where Claude starts: the Session's start directory, else its root. */
export const launchDirectory = (
  activation: ExecutorSessionActivationInput,
): string => activation.startDirectory?.path ?? activation.workingDirectory;

/** Keeps the variables Maia set and the SDK's own markers; drops the rest. */
export const claudeLaunchEnvironment = (
  requested: Readonly<Record<string, string | undefined>>,
  planned: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv => ({
  ...planned,
  ...Object.fromEntries(
    Object.entries(requested).flatMap(([key, value]) =>
      sdkKeys.has(key) && value !== undefined ? [[key, value]] : [],
    ),
  ),
});

/**
 * Session-lifetime bounds, matching the cooperative Codex executor tier; the
 * memory cap follows the Session's authority.
 */
const claudeSessionResourceLimits = {
  maximumCpuTimeMilliseconds: 12 * 60 * 60 * 1000,
  maximumProcessCount: 128,
  maximumWallTimeMilliseconds: 24 * 60 * 60 * 1000,
} as const;

/**
 * The Darwin process host caps pending output at 256 KiB for cooperative
 * tiers and refuses larger launches as `path_invalid`, like Codex's.
 */
const claudeStreamLimits = {
  maximumDataChunkBytes: 16 * 1024,
  maximumPendingInputBytes: 64 * 1024,
  maximumPendingOutputBytes: processResourcePolicy.maximumPendingOutputBytes,
} as const;

export type ClaudeSessionOwner = ProcessResourceOwner & {
  readonly commandId: string;
  readonly kind: "claude-code-session";
  readonly sessionId: string;
  readonly workspaceId: string;
};

/**
 * A reading Session's tree carries the read denials to the Linux helper. A
 * coding Session's asks for its `vendor-sandbox` filesystem mode instead:
 * Claude's own sandbox and rules hold the denials, and
 * `requireExpectedClaudeSpawn` has refused a command line without them. A
 * host-authority Session asks for the same mode and carries no denials, so
 * the helper applies no Landlock filesystem rule and keeps the cgroup,
 * limits, seccomp and scoping.
 */
const treeFilesystem = (
  access: ExecutorSessionActivationInput["access"],
  readDenials: readonly string[] | undefined,
): Pick<ProcessResourceLaunchRequest, "filesystem" | "readDenials"> => {
  if (access === "write") return { filesystem: "vendor-sandbox" };
  return readDenials === undefined || readDenials.length === 0
    ? {}
    : { readDenials };
};

export const claudeSessionLaunchRequest = (input: {
  readonly activation: ExecutorSessionActivationInput;
  readonly environment: NodeJS.ProcessEnv;
  /** Paths the Session's tree must not read: the runtime directory and auth file. */
  readonly readDenials?: readonly string[];
  readonly spawn: SpawnOptions;
}): ProcessResourceLaunchRequest => ({
  arguments_: input.spawn.args,
  environment: input.environment,
  executable: input.spawn.command,
  limits: {
    ...claudeSessionResourceLimits,
    maximumMemoryBytes: executorSessionMemoryBytes(input.activation),
  },
  owner: {
    commandId: input.activation.commandId,
    kind: "claude-code-session",
    sessionId: input.activation.sessionId,
    workspaceId: input.activation.workspaceId,
  },
  ...(input.activation.hostAuthority === undefined
    ? treeFilesystem(input.activation.access, input.readDenials)
    : { filesystem: "vendor-sandbox" as const }),
  standardInput: "pipe",
  streamLimits: claudeStreamLimits,
  workingDirectory: launchDirectory(input.activation),
});
