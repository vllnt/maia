import { join } from "node:path";

import type { Connection } from "@maiaos/protocol";

import type { ExecutorSessionActivationInput } from "../../conversation/index.js";
import {
  codexGatewayEnvironment,
  type GatewayLaunch,
} from "../../gateway/index.js";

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
