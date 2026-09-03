import type {
  LocalNodeRequestPayload,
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

type VoicePiRelayRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: "voice.pi.relay" }
>;

type VoiceRelayDatabase = Pick<
  NodeDatabaseResource,
  | "acknowledgeVoicePiRelay"
  | "claimPreparedVoicePiRelay"
  | "fenceVoicePiRelayOutcomeUnknown"
  | "prepareVoicePiRelay"
>;

const outcomeUnknown = () =>
  makeNodeRuntimeError(
    "outcome_unknown",
    "The Pi relay delivery outcome is unknown.",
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
