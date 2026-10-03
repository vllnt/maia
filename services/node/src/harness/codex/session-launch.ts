import { join } from "node:path";

import type { Connection } from "@maiaos/protocol";

import { leasedPortsEnvironment } from "../../port-lease/index.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";
import {
  codexGatewayArguments,
  codexGatewayEnvironment,
  type GatewayLaunch,
} from "../gateway/index.js";
import {
  WORKER_MCP_ENVIRONMENT,
  WORKER_MCP_SERVER,
  WORKER_MCP_TOOLS,
  type WorkerMcpLaunch,
} from "../worker-mcp/index.js";

import type { CodexSessionLaunch } from "./transport/index.js";

/**
 * Maia's first worker profile, verified against decoys: Codex may read the
 * worktree but not other folders, sibling account roots or credentials, and
 * the profile blocks writes and network.
 */
export const codexReadOnlyProfileArguments: readonly string[] = [
  "-c",
  'permissions.maia-read.extends=":read-only"',
  "-c",
  'permissions.maia-read.filesystem={":root"="deny",":minimal"="read",":workspace_roots"={"."="read"}}',
  "-c",
  'default_permissions="maia-read"',
  "-c",
  "mcp_servers={}",
];

/**
 * Maia's coding worker profile, verified against the same decoys: the
 * reading profile with the worktree writable. Codex still cannot read or
 * write other folders, sibling worktrees, account roots or credentials, and
 * the network stays off.
 */
export const codexWriteProfileArguments: readonly string[] = [
  "-c",
  'permissions.maia-write.extends=":read-only"',
  "-c",
  'permissions.maia-write.filesystem={":root"="deny",":minimal"="read",":workspace_roots"={"."="write"}}',
  "-c",
  'default_permissions="maia-write"',
  "-c",
  "mcp_servers={}",
];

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

const tomlKey = (name: string): string =>
  /^[\w-]+$/u.test(name) ? name : JSON.stringify(name);

/**
 * `mcp_servers={}` merges into the user's table instead of replacing it, so
 * Maia disables each configured server by name.
 */
export const codexWorkerArguments = (
  disabledMcpServers: readonly string[],
  access: ExecutorSessionActivationInput["access"] = "read",
): readonly string[] => [
  ...CODEX_WORKER_DISABLED_FEATURES.flatMap((feature) => [
    "--disable",
    feature,
  ]),
  ...(access === "write"
    ? codexWriteProfileArguments
    : codexReadOnlyProfileArguments),
  "-c",
  'web_search="disabled"',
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
  /** Paths the Session's tree must not read: the runtime directory and auth file. */
  readonly readDenials?: readonly string[];
  /** The Session's own credential and the Node origin; never the operator's bearer. */
  readonly sessionCredential?: Readonly<Record<string, string>>;
  readonly workerMcp?: WorkerMcpLaunch;
};

/** The exact launch allow-list plus `MAIA_PORTS` and the Session's own credential. */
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
  ...input.sessionCredential,
});

const appServerArguments = (input: LaunchInput): readonly string[] => [
  ...input.prefixArguments,
  "app-server",
  "--stdio",
  ...codexWorkerArguments(input.disabledMcpServers, input.activation.access),
  ...(input.gateway === undefined ? [] : codexGatewayArguments(input.gateway)),
  ...(input.workerMcp === undefined
    ? []
    : [
        "-c",
        `mcp_servers.${WORKER_MCP_SERVER}={command=${JSON.stringify(input.workerMcp.command)},args=${JSON.stringify(input.workerMcp.args)},env_vars=${JSON.stringify(WORKER_MCP_ENVIRONMENT)},enabled=true,required=true,enabled_tools=${JSON.stringify(WORKER_MCP_TOOLS)}}`,
      ]),
];

export const codexSessionLaunch = (input: LaunchInput): CodexSessionLaunch => ({
  arguments_: appServerArguments(input),
  environment: launchEnvironment(input),
  executable: input.executable,
  owner: {
    commandId: input.activation.commandId,
    kind: "codex-session",
    sessionId: input.activation.sessionId,
    workspaceId: input.activation.workspaceId,
  },
  ...(input.readDenials === undefined || input.readDenials.length === 0
    ? {}
    : { readDenials: input.readDenials }),
  workingDirectory: input.activation.workingDirectory,
});
