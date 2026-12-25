import type {
  Connection,
  ConnectionLoginStartParameters,
  ConnectionLoginStartResult,
  ConnectionModelsListResult,
  ConnectionUsage,
} from "@maiaos/protocol";
import type { Effect, Redacted, Scope } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";

import type { ClaudeLoginDependencies } from "./claude-login.js";

export type ConnectionLogin = ConnectionLoginStartResult["login"];

export type ConnectionUsageService = {
  /** Hands a waiting Claude Code sign-in its pasted code; fails when the CLI cannot finish it. */
  readonly completeLogin: (
    connection: Connection,
    loginId: string,
    authorizationCode: Redacted.Redacted,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Ends a Claude Code sign-in that still waits for its code. */
  readonly endLogin: (
    connection: Connection,
    loginId: string,
  ) => Effect.Effect<void>;
  /** Asks a Codex account's CLI which models it can pick now (`model/list`). */
  readonly listModels: (
    connection: Connection,
  ) => Effect.Effect<ConnectionModelsListResult, NodeRuntimeError>;
  /** Reads the vendor now; a failed read becomes the snapshot's `unavailable`. */
  readonly refresh: (connection: Connection) => Effect.Effect<ConnectionUsage>;
  /** Starts the vendor sign-in the flow names and keeps it alive in the background until it ends. */
  readonly startLogin: (
    connection: Connection,
    flow: ConnectionLoginStartParameters["flow"],
  ) => Effect.Effect<ConnectionLogin, NodeRuntimeError>;
  readonly verifyModelDefault?: (
    connection: Connection,
    model: string | undefined,
    cwd: string | undefined,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /**
   * Holds the account's sign-in lock for the whole effect: a start or a
   * completion runs inside it, from its replay check to its journal write.
   */
  readonly withLoginLock: <TValue, TError, TContext>(
    connectionId: string,
    effect: Effect.Effect<TValue, TError, TContext>,
  ) => Effect.Effect<TValue, TError, TContext>;
};

export type ConnectionUsageDependencies = {
  /** Claude Code's own sign-in runs the approved `claude` under the manager, with the Node's minimal environment. */
  readonly claude: Omit<ClaudeLoginDependencies, "minutes">;
  readonly codex: {
    readonly environment: Readonly<NodeJS.ProcessEnv>;
    readonly maiaVersion: string;
    readonly manager: ProcessResourceManagerService;
    readonly resolveExecutable: () => Effect.Effect<
      {
        readonly executable: string;
        readonly prefixArguments: readonly string[];
      },
      NodeRuntimeError
    >;
  };
  readonly nodePrivateRoot: string;
  readonly recordUsage: (
    connectionId: string,
    usage: ConnectionUsage,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Owns the background sign-in waits; closing it ends them. */
  readonly scope: Scope.Scope;
};
