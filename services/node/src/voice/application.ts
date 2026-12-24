import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import {
  VOICE_MANAGED_TURN_SCHEMA_VERSION,
  voiceManagedTurnPreviewResultSchema,
} from "@maiaos/protocol/voice-orchestrator";
import type { VoicePiRelayResult } from "@maiaos/protocol/voice-pi-relay";
import { Effect } from "effect";

import {
  fenceUnknownOutcome,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { issuePreviewProof } from "../runtime/index.js";
import type { NodeDatabaseOperations } from "../storage/database/operations/index.js";

import type { VoicePiRelayEffect } from "./effect.js";
import type { VoiceOrchestratorService } from "./orchestrator.js";
import { voicePiRelayRequestDigest } from "./request-digest.js";
import type { VoicePiRelayDatabaseOperations } from "./storage/index.js";

const LOCAL_USER_ACTOR_ID = "actor_local_user";

type VoiceRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `voice.${string}` }
>;
type VoiceOrchestratorContextRequest = Extract<
  VoiceRequest,
  { readonly method: "voice.orchestrator.context.show" }
>;
type VoiceOrchestratorToolRequest = Extract<
  VoiceRequest,
  { readonly method: "voice.orchestrator.tool.call" }
>;
type VoicePiRelayRequest = Extract<
  VoiceRequest,
  { readonly method: "voice.pi.relay" }
>;
type VoicePiRelayPreviewRequest = Extract<
  VoiceRequest,
  { readonly method: "voice.pi.relay.preview" }
>;
type VoicePiRelayReconcileRequest = Extract<
  VoiceRequest,
  { readonly method: "voice.pi.relay.reconcile" }
>;

type VoiceRelayDatabase = Pick<
  VoicePiRelayDatabaseOperations,
  | "acknowledgeVoicePiRelay"
  | "claimPreparedVoicePiRelay"
  | "fenceVoicePiRelayOutcomeUnknown"
  | "prepareVoicePiRelay"
  | "previewVoicePiRelay"
  | "reconcileVoicePiRelay"
> &
  Pick<NodeDatabaseOperations, "showActiveWorkspaceContext">;

const outcomeUnknown = () =>
  makeNodeRuntimeError(
    "outcome_unknown",
    "The Pi relay delivery outcome is unknown.",
  );

const relayUnavailable = () =>
  makeNodeRuntimeError(
    "command_not_implemented",
    "The Pi voice relay service is unavailable.",
  );

const prepareRelay = (
  database: VoiceRelayDatabase,
  request: VoicePiRelayRequest,
) =>
  database.prepareVoicePiRelay({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: request.parameters,
    requestDigest: voicePiRelayRequestDigest(request.parameters),
  });

const dispatchClaimedRelay = (input: {
  readonly database: VoiceRelayDatabase;
  readonly delivery: VoicePiRelayResult["delivery"];
  readonly piSessionId: string;
  readonly relay: VoicePiRelayEffect["Service"];
  readonly request: VoicePiRelayRequest;
}) =>
  Effect.gen(function* () {
    yield* input.relay.dispatch({
      body: input.request.parameters.body,
      commandId: input.request.parameters.commandId,
      sessionId: input.piSessionId,
      workspaceId: input.request.parameters.workspaceId,
    });
    const acknowledged = yield* input.database.acknowledgeVoicePiRelay(
      input.request.parameters.commandId,
    );
    if (acknowledged.phase !== "acknowledged")
      return yield* Effect.fail(outcomeUnknown());
    return { ...acknowledged.result, delivery: input.delivery };
  }).pipe(Effect.mapError(() => outcomeUnknown()));

export const executeVoicePiRelayRequest = Effect.fn("VoicePiRelay.execute")(
  function* (
    database: VoiceRelayDatabase,
    relay: VoicePiRelayEffect["Service"],
    request: VoicePiRelayRequest,
  ): Effect.fn.Return<VoicePiRelayResult, NodeRuntimeError> {
    const prepared = yield* prepareRelay(database, request);
    if (prepared.phase === "acknowledged") return prepared.result;
    if (prepared.phase !== "prepared")
      return yield* Effect.fail(outcomeUnknown());
    const claim = yield* database.claimPreparedVoicePiRelay(request.parameters);
    if (claim.kind !== "claimed") return yield* Effect.fail(outcomeUnknown());
    const dispatched = dispatchClaimedRelay({
      database,
      delivery: prepared.delivery,
      piSessionId: claim.piSessionId,
      relay,
      request,
    });
    return yield* fenceUnknownOutcome(dispatched, () =>
      database.fenceVoicePiRelayOutcomeUnknown(request.parameters.commandId),
    );
  },
);

const executeVoicePiRelayPreviewRequest = Effect.fn("VoicePiRelay.preview")(
  function* (
    database: VoiceRelayDatabase,
    request: VoicePiRelayPreviewRequest,
  ) {
    const proof = yield* issuePreviewProof;
    return yield* database.previewVoicePiRelay({
      actorId: LOCAL_USER_ACTOR_ID,
      parameters: request.parameters,
      proof,
    });
  },
);

const executeVoiceOrchestratorRequest = (
  orchestrator: VoiceOrchestratorService,
  request: VoiceOrchestratorContextRequest | VoiceOrchestratorToolRequest,
) =>
  request.method === "voice.orchestrator.context.show"
    ? orchestrator.showContext
    : orchestrator.callTool(request.parameters);

const executeVoicePiRelayReconcileRequest = (
  database: VoiceRelayDatabase,
  request: VoicePiRelayReconcileRequest,
) => database.reconcileVoicePiRelay(request.parameters.commandId);

type VoiceRequestServices = {
  readonly database: VoiceRelayDatabase;
  readonly orchestrator?: VoiceOrchestratorService;
  readonly relay?: VoicePiRelayEffect["Service"];
};

const requireOrchestrator = (
  services: VoiceRequestServices,
): Effect.Effect<VoiceOrchestratorService, NodeRuntimeError> =>
  services.orchestrator === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "The Maia Node voice orchestrator is unavailable.",
        ),
      )
    : Effect.succeed(services.orchestrator);

const previewManagedTurn = Effect.fn("Voice.previewManagedTurn")(function* (
  services: VoiceRequestServices,
  parameters: Extract<
    VoiceRequest,
    { readonly method: "voice.managed-turn.preview" }
  >["parameters"],
) {
  const orchestrator = yield* requireOrchestrator(services);
  const preview = yield* orchestrator.prepareManagedTurn(parameters);
  const { turnSendSupported: _turnSendSupported, ...result } = preview;
  return yield* Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "storage_corrupt",
        "The managed voice preview is invalid.",
      ),
    try: () =>
      voiceManagedTurnPreviewResultSchema.parse({
        ...result,
        method: "voice.managed-turn.preview",
        releaseQualified: false,
        schemaVersion: VOICE_MANAGED_TURN_SCHEMA_VERSION,
      }),
  });
});

const executeRelayRequest = (
  services: VoiceRequestServices,
  request:
    | VoicePiRelayPreviewRequest
    | VoicePiRelayReconcileRequest
    | VoicePiRelayRequest,
) => {
  if (request.method === "voice.pi.relay.preview")
    return executeVoicePiRelayPreviewRequest(services.database, request);
  if (request.method === "voice.pi.relay.reconcile")
    return executeVoicePiRelayReconcileRequest(services.database, request);
  return services.relay === undefined
    ? Effect.fail(relayUnavailable())
    : executeVoicePiRelayRequest(services.database, services.relay, request);
};

export const executeVoiceRequest = Effect.fn("Voice.execute")(function* (
  services: VoiceRequestServices,
  request: VoiceRequest,
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  if (
    request.method === "voice.orchestrator.context.show" ||
    request.method === "voice.orchestrator.tool.call"
  ) {
    const orchestrator = yield* requireOrchestrator(services);
    return yield* executeVoiceOrchestratorRequest(orchestrator, request);
  }
  if (request.method === "voice.managed-turn.preview")
    return yield* previewManagedTurn(services, request.parameters);
  if (request.method === "voice.managed-turn.confirm") {
    const orchestrator = yield* requireOrchestrator(services);
    return yield* orchestrator.confirmManagedTurn(request.parameters);
  }
  return yield* executeRelayRequest(services, request);
});
