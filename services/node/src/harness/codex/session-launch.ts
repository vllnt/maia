import { join } from "node:path";

import type { Connection } from "@maiaos/protocol";

import type { ExecutorSessionActivationInput } from "../conversation/index.js";

import type { CodexSessionLaunch } from "./transport.js";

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

const appServerArguments = (prefix: readonly string[]): readonly string[] => [
  ...prefix,
  "app-server",
  "--stdio",
  "--disable",
  "plugins",
  "--disable",
  "apps",
  ...codexReadOnlyProfileArguments,
];

export const codexSessionLaunch = (input: {
  readonly activation: ExecutorSessionActivationInput;
  readonly base: Readonly<NodeJS.ProcessEnv>;
  readonly connection: Connection;
  readonly executable: string;
  readonly prefixArguments: readonly string[];
}): CodexSessionLaunch => ({
  arguments_: appServerArguments(input.prefixArguments),
  environment: codexSessionEnvironment({
    base: input.base,
    connection: input.connection,
    temporaryDirectory: codexSessionTemporaryDirectory(input.activation),
  }),
  executable: input.executable,
  owner: {
    commandId: input.activation.commandId,
    kind: "codex-session",
    sessionId: input.activation.sessionId,
    workspaceId: input.activation.workspaceId,
  },
  workingDirectory: input.activation.workingDirectory,
});
