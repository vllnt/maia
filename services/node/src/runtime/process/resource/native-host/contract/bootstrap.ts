import type { Effect, Scope, Stream } from "effect";

import type { NodeRuntimeError } from "../../../../errors/index.js";
import type {
  ProcessLaunchAuthorization,
  ProcessTreeContainment,
  RegisteredProcessResourceLaunchRequest,
} from "../../contract/index.js";
import type { NativeProcessHostArtifactLease } from "../artifact/index.js";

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
  /**
   * Where the helper keeps its tree, read after PREPARED for the launch
   * permit, so a Node that restarts after a crash can prove the tree ended.
   * A record, not a handle: nothing signals through it.
   */
  readonly containment?: Effect.Effect<ProcessTreeContainment | undefined>;
  readonly exit: Effect.Effect<NativeProcessHostHelperExit, NodeRuntimeError>;
  /**
   * Lets the helper outlive the scope that ends next: that scope closes the
   * control channel and leaves the helper running, where it would kill it. A
   * transport whose helper cannot hold a lease leaves it out.
   */
  readonly keep?: Effect.Effect<void>;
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

/** What a launch adds to the start of its helper. */
export type NativeProcessHostOpenOptions = {
  readonly authorization?: ProcessLaunchAuthorization;
  /**
   * The cgroup a Linux helper joins before anything reaches it. A bootstrap
   * fails the launch when the helper cannot join; another target ignores it.
   */
  readonly placement?: string;
};

export type NativeProcessHostBootstrap = {
  readonly open: (
    artifact: NativeProcessHostArtifactLease,
    request: RegisteredProcessResourceLaunchRequest,
    options?: NativeProcessHostOpenOptions,
  ) => Effect.Effect<NativeProcessHostTransport, NodeRuntimeError, Scope.Scope>;
};
