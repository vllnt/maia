import type { FailureDetail, Turn, TurnTokenUsage } from "@maiaos/protocol";
import type { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { RuntimeSessionObservation } from "../conversation/index.js";

export type PiManagedSessionBinding = {
  readonly executableVersion: string;
  readonly runtimeSessionId: string;
  readonly runtimeThreadId: string;
};

export type PiManagedTurnOperations = {
  readonly beforeDispatch: () => Effect.Effect<void, NodeRuntimeError>;
  /** Claims nothing when `refuseWhen` reads true, read inside the claim's lock. */
  readonly claimNext: (
    refuseWhen?: Effect.Effect<boolean>,
  ) => Effect.Effect<Turn | undefined, NodeRuntimeError>;
  readonly onCompleted: (input: {
    readonly responseText: string;
    readonly tokenUsage?: TurnTokenUsage;
    readonly turnId: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly onFailed: (input: {
    readonly failure?: FailureDetail;
    readonly reason:
      | "output_limit_exceeded"
      | "protocol_invalid"
      | "runtime_exited"
      | "runtime_failed"
      | "turn_deadline_exceeded"
      | "turn_rejected";
    readonly state: "failed" | "outcome-unknown";
    readonly turnId: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly onInterrupted: (
    turnId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly onStarted: (input: {
    readonly runtimeTurnId: string;
    readonly turnId: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
};

export type PiManagedProviderSelection = {
  readonly model: string;
  readonly poolId: string;
  readonly providerId: string;
};

export type PiManagedSessionActivationInput = {
  /** Stable across one durable launch or recovery claim. */
  readonly activationAttemptId: string;
  readonly commandId: string;
  readonly nodePrivateRoot: string;
  readonly onFailed: (
    reason: "activation_failed" | "runtime_exited",
    failure?: FailureDetail,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly onStarted: (
    binding: PiManagedSessionBinding,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly provider: PiManagedProviderSelection;
  readonly request:
    | {
        readonly kind: "resume";
        readonly runtimeSessionId: string;
        readonly runtimeThreadId: string;
      }
    | { readonly kind: "start" };
  readonly sessionId: string;
  /**
   * Answers whether the Session still wants this launch. The scheduler asks
   * once it has registered the fiber, right before the runtime opens, so a stop
   * or archive that landed earlier ends the launch and a later one interrupts
   * the registered fiber; the runtime never opens for a Session that ended.
   */
  readonly stillWanted?: Effect.Effect<boolean, NodeRuntimeError>;
  readonly turns: PiManagedTurnOperations;
  readonly workingDirectory: string;
  readonly workspaceId: string;
};

export type PiManagedRuntimeService = {
  readonly activateSession: (
    input: PiManagedSessionActivationInput,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly interruptRunningTurn: (input: {
    readonly runtimeTurnId: string;
    readonly sessionId: string;
  }) => Effect.Effect<{ readonly acknowledged: true }, NodeRuntimeError>;
  /** Live Sessions this runtime hosts; absent where it cannot observe them. */
  readonly observeSessions?: Effect.Effect<
    readonly RuntimeSessionObservation[]
  >;
  /**
   * Ends the live runtime of one Session and answers whether it ended within
   * the stop deadline; absent where the runtime cannot stop one Session. It
   * selects the Session's activation first, then ends that activation if
   * `confirm` answers true, so a check made after a newer activation
   * started cannot end the newer one.
   */
  readonly stopSession?: (
    sessionId: string,
    confirm?: Effect.Effect<boolean, NodeRuntimeError>,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
  readonly wakeSession: (
    sessionId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
};
