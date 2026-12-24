import type {
  VoicePiRelayParameters,
  VoicePiRelayPreviewResult,
  VoicePiRelayReconcileResult,
} from "@maiaos/protocol/voice-pi-relay";
import type { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import type { previewManagedVoiceTurn } from "./managed-preview.js";
import type {
  dispatchManagedVoiceTurn,
  prepareVoicePiRelay,
} from "./relay-dispatch.js";
import type { previewVoicePiRelay } from "./relay-preview.js";
import type { VoicePiRelayClaim, VoicePiRelayCommand } from "./relay-shapes.js";

/** The database operations the voice Pi relay adds to the Node database. */
export type VoicePiRelayDatabaseOperations = {
  readonly acknowledgeVoicePiRelay: (
    commandId: string,
  ) => Effect.Effect<VoicePiRelayCommand, NodeRuntimeError>;
  readonly claimPreparedVoicePiRelay: (
    parameters: VoicePiRelayParameters,
  ) => Effect.Effect<VoicePiRelayClaim, NodeRuntimeError>;
  readonly dispatchManagedVoiceTurn: (
    input: Parameters<typeof dispatchManagedVoiceTurn>[1],
  ) => Effect.Effect<
    ReturnType<typeof dispatchManagedVoiceTurn>,
    NodeRuntimeError
  >;
  readonly fenceVoicePiRelayOutcomeUnknown: (
    commandId: string,
  ) => Effect.Effect<VoicePiRelayCommand, NodeRuntimeError>;
  readonly prepareVoicePiRelay: (
    input: Parameters<typeof prepareVoicePiRelay>[1],
  ) => Effect.Effect<VoicePiRelayCommand, NodeRuntimeError>;
  readonly previewManagedVoiceTurn: (
    input: Parameters<typeof previewManagedVoiceTurn>[1],
  ) => Effect.Effect<
    ReturnType<typeof previewManagedVoiceTurn>,
    NodeRuntimeError
  >;
  readonly previewVoicePiRelay: (
    input: Parameters<typeof previewVoicePiRelay>[1],
  ) => Effect.Effect<VoicePiRelayPreviewResult, NodeRuntimeError>;
  readonly readVoicePiRelay: (
    commandId: string,
  ) => Effect.Effect<VoicePiRelayCommand, NodeRuntimeError>;
  readonly reconcileInFlightVoicePiRelays: () => Effect.Effect<
    number,
    NodeRuntimeError
  >;
  readonly reconcileVoicePiRelay: (
    commandId: string,
  ) => Effect.Effect<VoicePiRelayReconcileResult, NodeRuntimeError>;
};
