import { randomBytes } from "node:crypto";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
  VoicePiRelayResult,
} from "@maiaos/protocol";
import { Effect, Exit } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";
import type { NodeDatabaseResource } from "../storage/node-database.js";

import type { VoicePiRelayEffect } from "./effect.js";
import { voicePiRelayRequestDigest } from "./request-digest.js";

const LOCAL_USER_ACTOR_ID = "actor_local_user";

type VoiceRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `voice.${string}` }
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
  NodeDatabaseResource,
  | "acknowledgeVoicePiRelay"
  | "claimPreparedVoicePiRelay"
  | "fenceVoicePiRelayOutcomeUnknown"
  | "prepareVoicePiRelay"
  | "previewVoicePiRelay"
  | "reconcileVoicePiRelay"
>;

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
    return yield* Effect.onExit(dispatched, (exit) =>
      Exit.isSuccess(exit)
        ? Effect.void
        : database
            .fenceVoicePiRelayOutcomeUnknown(request.parameters.commandId)
            .pipe(Effect.asVoid),
    );
  },
);

const executeVoicePiRelayPreviewRequest = Effect.fn("VoicePiRelay.preview")(
  function* (
    database: VoiceRelayDatabase,
    request: VoicePiRelayPreviewRequest,
  ) {
    const proof = yield* Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_failed",
          "The Pi relay preview proof could not be generated.",
        ),
      try: () => randomBytes(32).toString("base64url"),
    });
    return yield* database.previewVoicePiRelay({
      actorId: LOCAL_USER_ACTOR_ID,
      parameters: request.parameters,
      proof,
    });
  },
);

const executeVoicePiRelayReconcileRequest = (
  database: VoiceRelayDatabase,
  request: VoicePiRelayReconcileRequest,
) => database.reconcileVoicePiRelay(request.parameters.commandId);

export const executeVoiceRequest = Effect.fn("Voice.execute")(
  function* (
    database: VoiceRelayDatabase,
    relay: VoicePiRelayEffect["Service"] | undefined,
    request: VoiceRequest,
  ): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
    if (request.method === "voice.pi.relay.preview")
      return yield* executeVoicePiRelayPreviewRequest(database, request);
    if (request.method === "voice.pi.relay.reconcile")
      return yield* executeVoicePiRelayReconcileRequest(database, request);
    if (relay === undefined) return yield* Effect.fail(relayUnavailable());
    return yield* executeVoicePiRelayRequest(database, relay, request);
  },
);
