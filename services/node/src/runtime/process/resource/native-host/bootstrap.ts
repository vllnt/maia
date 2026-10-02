import type { Effect, Scope, Stream } from "effect";

import type { NodeRuntimeError } from "../../../errors/index.js";
import type {
  ProcessLaunchAuthorization,
  RegisteredProcessResourceLaunchRequest,
} from "../contract/index.js";

import type { NativeProcessHostArtifactLease } from "./artifact/index.js";

export type NativeProcessHostHelperExit = {
  readonly code: null | number;
  readonly signal: null | string;
};

/**
 * Private control channel. A target-specific bootstrap owns exact artifact
 * launch and never returns a PID, ChildProcess, kernel handle, or kill token.
 */
export type NativeProcessHostTransport = {
  readonly abortHelper: Effect.Effect<void>;
  readonly closeInput: Effect.Effect<void>;
  readonly exit: Effect.Effect<NativeProcessHostHelperExit, NodeRuntimeError>;
  /**
   * Platform transports may expose their already-serialized byte callback to
   * avoid a per-snapshot Stream scheduling hop. Throwing from the callback
   * fails the listener and closes the process-host connection.
   */
  readonly listenSerialized?: (
    accept: (chunk: Uint8Array) => void,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly read: Stream.Stream<Uint8Array, NodeRuntimeError>;
  readonly write: (bytes: Uint8Array) => Effect.Effect<void, NodeRuntimeError>;
};

export type NativeProcessHostBootstrap = {
  readonly open: (
    artifact: NativeProcessHostArtifactLease,
    request: RegisteredProcessResourceLaunchRequest,
    authorization?: ProcessLaunchAuthorization,
  ) => Effect.Effect<NativeProcessHostTransport, NodeRuntimeError, Scope.Scope>;
};
