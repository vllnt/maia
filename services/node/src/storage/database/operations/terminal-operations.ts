import type {
  LiveTerminalControllerAcquireParameters,
  LiveTerminalControllerAcquireResult,
  LiveTerminalControllerReleaseParameters,
  LiveTerminalControllerReleaseResult,
  LiveTerminalControllerRequestParameters,
  LiveTerminalControllerRequestResult,
  LiveTerminalControllerRequestShowParameters,
  LiveTerminalControllerRequestShowResult,
  LiveTerminalCreateParameters,
  LiveTerminalCreateResult,
  LiveTerminalFailure,
  LiveTerminalMutationOutcomeUnknown,
  TerminalCreateParameters,
  TerminalCreateResult,
  TerminalEventsListParameters,
  TerminalEventsListResult,
  TerminalListParameters,
  TerminalListResult,
  TerminalShowResult,
} from "@maiaos/protocol";
import type { Effect } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type {
  LiveTerminalLaunchContext,
  LiveTerminalNativeMutationResult,
  LiveTerminalNativePreparation,
  LiveTerminalProcessSettlement,
  NativeAcknowledgement,
  PreparedLiveTerminalCreate,
  prepareLiveTerminalNativeMutation,
} from "../../../terminal/storage/commands/index.js";
import type { TerminalPlatform } from "../../../terminal/storage/index.js";
import type {
  LiveTerminalAdoptionPoint,
  LiveTerminalMutationIdentity,
  LiveTerminalMutationRecord,
  PrepareLiveTerminalRestartInput,
} from "../../../terminal/storage/live/index.js";
import type { readLiveTerminalSession } from "../../../terminal/storage/record/index.js";

/** The Node database's terminal operations that no domain module declares. */
export type NodeTerminalOperations = {
  readonly acknowledgeLiveTerminalCreate: (input: {
    readonly commandId: string;
    readonly requestDigest: string;
  }) => Effect.Effect<LiveTerminalCreateResult, NodeRuntimeError>;
  readonly acknowledgeLiveTerminalNativeMutation: (input: {
    readonly acknowledgement: NativeAcknowledgement;
    readonly commandId: string;
    readonly requestDigest: string;
  }) => Effect.Effect<LiveTerminalNativeMutationResult, NodeRuntimeError>;
  readonly acquireLiveTerminalController: (input: {
    readonly parameters: LiveTerminalControllerAcquireParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<LiveTerminalControllerAcquireResult, NodeRuntimeError>;
  readonly claimLiveTerminalMutationDispatch: (
    input: LiveTerminalMutationIdentity & {
      readonly verifyAuthority: Effect.Effect<void, NodeRuntimeError>;
    },
  ) => Effect.Effect<LiveTerminalMutationRecord, NodeRuntimeError>;
  readonly createTerminal: (input: {
    readonly actorId: string;
    readonly parameters: TerminalCreateParameters;
    readonly platform: TerminalPlatform;
    readonly requestDigest: string;
  }) => Effect.Effect<TerminalCreateResult, NodeRuntimeError>;
  readonly listTerminalEvents: (
    input: TerminalEventsListParameters,
  ) => Effect.Effect<TerminalEventsListResult, NodeRuntimeError>;
  readonly listTerminals: (
    input: TerminalListParameters,
  ) => Effect.Effect<TerminalListResult, NodeRuntimeError>;
  readonly markLiveTerminalMutationAttempted: (
    input: LiveTerminalMutationIdentity,
  ) => Effect.Effect<LiveTerminalMutationRecord, NodeRuntimeError>;
  readonly prepareLiveTerminalCreate: (input: {
    readonly parameters: LiveTerminalCreateParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<PreparedLiveTerminalCreate, NodeRuntimeError>;
  readonly prepareLiveTerminalNativeMutation: (
    input: Omit<LiveTerminalNativePreparation, "recordedAt">,
  ) => Effect.Effect<
    ReturnType<typeof prepareLiveTerminalNativeMutation>,
    NodeRuntimeError
  >;
  readonly prepareLiveTerminalRestart: (
    input: Omit<PrepareLiveTerminalRestartInput, "recordedAt">,
  ) => Effect.Effect<LiveTerminalMutationRecord, NodeRuntimeError>;
  /** Where a running live Terminal stands for adoption; none for one that does not run. */
  readonly readLiveTerminalAdoptionPoint: (
    terminalId: string,
  ) => Effect.Effect<LiveTerminalAdoptionPoint | undefined, NodeRuntimeError>;
  readonly readLiveTerminalLaunchContext: (
    workspaceId: string,
  ) => Effect.Effect<LiveTerminalLaunchContext, NodeRuntimeError>;
  readonly readLiveTerminalSession: (
    terminalId: string,
  ) => Effect.Effect<
    ReturnType<typeof readLiveTerminalSession>,
    NodeRuntimeError
  >;
  readonly reconcileLiveTerminalControllerPolicy: (input: {
    readonly terminalGeneration: number;
    readonly terminalId: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly recordLiveTerminalNativeOutcomeUnknown: (input: {
    readonly commandId: string;
    readonly failure?: LiveTerminalFailure;
    readonly reason:
      | "deadline_exceeded"
      | "host_failed"
      | "interrupted"
      | "native_acknowledgement_lost"
      | "transport_failed";
    readonly requestDigest: string;
    readonly settlement?: {
      readonly cleanup: "known_identity_members_complete" | "unknown";
      readonly exit:
        | { readonly code: null | number; readonly signal: null | string }
        | { readonly failed: true };
    };
  }) => Effect.Effect<LiveTerminalMutationOutcomeUnknown, NodeRuntimeError>;
  readonly recordLiveTerminalProcessSettlement: (
    input: Omit<LiveTerminalProcessSettlement, "recordedAt">,
  ) => Effect.Effect<
    ReturnType<typeof readLiveTerminalSession>,
    NodeRuntimeError
  >;
  readonly recordLiveTerminalRestartSourceCleanup: (
    input: LiveTerminalMutationIdentity & {
      readonly acknowledgementDigest: string;
    },
  ) => Effect.Effect<LiveTerminalMutationRecord, NodeRuntimeError>;
  readonly releaseLiveTerminalController: (input: {
    readonly parameters: LiveTerminalControllerReleaseParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<LiveTerminalControllerReleaseResult, NodeRuntimeError>;
  readonly requestLiveTerminalController: (input: {
    readonly parameters: LiveTerminalControllerRequestParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<LiveTerminalControllerRequestResult, NodeRuntimeError>;
  readonly showLiveTerminalControllerRequest: (
    parameters: LiveTerminalControllerRequestShowParameters,
  ) => Effect.Effect<LiveTerminalControllerRequestShowResult, NodeRuntimeError>;
  readonly showTerminal: (
    terminalId: string,
  ) => Effect.Effect<TerminalShowResult, NodeRuntimeError>;
};
