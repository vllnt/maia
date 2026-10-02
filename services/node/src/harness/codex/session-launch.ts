import { join } from "node:path";

import type { Connection } from "@maiaos/protocol";

import { leasedPortsEnvironment } from "../../port-lease/index.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";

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
): readonly string[] => [
  ...CODEX_WORKER_DISABLED_FEATURES.flatMap((feature) => [
    "--disable",
    feature,
  ]),
  ...codexReadOnlyProfileArguments,
  "-c",
  'web_search="disabled"',
  ...disabledMcpServers.flatMap((name) => [
    "-c",
    `mcp_servers.${tomlKey(name)}.enabled=false`,
  ]),
];

const inheritedKeys = ["HOME", "LANG", "LC_ALL", "PATH", "USER"] as const;

/** Environment for one Session: explicit account root, private temp, no ambient CODEX_HOME. */
export const codexSessionEnvironment = (input: {
  readonly base: Readonly<NodeJS.ProcessEnv>;
  readonly connection: Connection;
  readonly temporaryDirectory: string;
}): NodeJS.ProcessEnv => {
  const inherited = inheritedKeys.flatMap((key) => {
    const value = input.base[key];
    return value === undefined ? [] : [[key, value] as const];
  });
  return Object.fromEntries([
    ...inherited,
    ["TMPDIR", input.temporaryDirectory],
    ...(input.connection.configRoot.kind === "maia-managed"
      ? [["CODEX_HOME", input.connection.configRoot.path] as const]
      : []),
  ]);
};

export const codexSessionTemporaryDirectory = (
  activation: Pick<
    ExecutorSessionActivationInput,
    "nodePrivateRoot" | "sessionId"
  >,
): string =>
  join(
    activation.nodePrivateRoot,
    "harness",
    "codex",
    activation.sessionId,
    "tmp",
  );

const appServerArguments = (
  prefix: readonly string[],
  disabledMcpServers: readonly string[],
): readonly string[] => [
  ...prefix,
  "app-server",
  "--stdio",
  ...codexWorkerArguments(disabledMcpServers),
];

export const codexSessionLaunch = (input: {
  readonly activation: ExecutorSessionActivationInput;
  readonly base: Readonly<NodeJS.ProcessEnv>;
  readonly connection: Connection;
  readonly disabledMcpServers: readonly string[];
  readonly executable: string;
  /** Ports the Session already leases, announced as `MAIA_PORTS`. */
  readonly leasedPorts?: readonly number[];
  readonly prefixArguments: readonly string[];
}): CodexSessionLaunch => ({
  arguments_: appServerArguments(
    input.prefixArguments,
    input.disabledMcpServers,
  ),
  environment: {
    ...codexSessionEnvironment({
      base: input.base,
      connection: input.connection,
      temporaryDirectory: codexSessionTemporaryDirectory(input.activation),
    }),
    ...leasedPortsEnvironment(input.leasedPorts ?? []),
  },
  executable: input.executable,
  owner: {
    commandId: input.activation.commandId,
    kind: "codex-session",
    sessionId: input.activation.sessionId,
    workspaceId: input.activation.workspaceId,
  },
  workingDirectory: input.activation.workingDirectory,
});
