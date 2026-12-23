import {
  MAX_VOICE_ORCHESTRATOR_TOOL_CALLS,
  voiceOrchestratorToolCallSchema,
} from "@maiaos/protocol/voice-orchestrator";
import { VOICE_PI_RELAY_PROOF_TTL_MS } from "@maiaos/protocol/voice-pi-relay";
import { Clock, Effect, SynchronizedRef } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { wakeQueuedTurn } from "../../session/turn/application/index.js";

import { contextIsCurrent, makePreviewProof } from "./calls.js";
import { sha256 } from "./context.js";
import {
  type ActiveVoiceContext,
  type CachedCall,
  LOCAL_USER_ACTOR_ID,
  type ManagedTurnParameters,
  type VoiceOrchestratorDatabase,
  type VoiceOrchestratorDependencies,
  type VoiceOrchestratorService,
  type VoiceOrchestratorState,
} from "./state.js";

const requireManagedContext = Effect.fn(
  "VoiceOrchestrator.requireManagedContext",
)(function* (
  current: VoiceOrchestratorState,
  parameters: ManagedTurnParameters,
) {
  const active = current.contexts.get(parameters.scopeId);
  const call = voiceOrchestratorToolCallSchema.safeParse({
    args: { action: "ask", utterance: parameters.utterance },
    toolCallId: parameters.toolCallId,
    toolName: "maia",
  });
  if (
    active?.context.systemPromptSha256 !== parameters.systemPromptSha256 ||
    !call.success
  )
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "The managed voice context or input is invalid, missing, or mismatched.",
      ),
    );
  return active;
});

const managedAuthorityInput = (
  active: ActiveVoiceContext,
  parameters: ManagedTurnParameters,
  authority: { readonly expiresAt: number; readonly proof: string },
) => ({
  actorId: LOCAL_USER_ACTOR_ID,
  commandId: `managed_voice_${sha256(`${active.context.scope.id}\0${parameters.toolCallId}`).slice(0, 48)}`,
  expectedSessionRevision: parameters.expectedSessionRevision,
  projectId: parameters.projectId,
  proof: authority.proof,
  sessionId: parameters.sessionId,
  utterance: parameters.utterance,
  voice: {
    actorId: LOCAL_USER_ACTOR_ID,
    ...active.context.scope,
    expiresAt: new Date(authority.expiresAt).toISOString(),
  },
});

const requestManagedPreview = Effect.fn(
  "VoiceOrchestrator.requestManagedPreview",
)(function* (
  database: VoiceOrchestratorDatabase,
  active: ActiveVoiceContext,
  input: {
    readonly expiresAt: number;
    readonly parameters: ManagedTurnParameters;
  },
) {
  const { expiresAt, parameters } = input;
  const proof = yield* makePreviewProof;
  return yield* database.previewManagedVoiceTurn(
    managedAuthorityInput(active, parameters, { expiresAt, proof }),
  );
});

const managedCallConflict = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The managed voice call is missing or bound to different input.",
  );

const managedFingerprint = (parameters: ManagedTurnParameters): string =>
  sha256(
    JSON.stringify({
      expectedSessionRevision: parameters.expectedSessionRevision,
      projectId: parameters.projectId,
      scopeId: parameters.scopeId,
      sessionId: parameters.sessionId,
      systemPromptSha256: parameters.systemPromptSha256,
      toolCallId: parameters.toolCallId,
      utterance: parameters.utterance,
    }),
  );

export const makePrepareManagedTurn =
  (
    dependencies: VoiceOrchestratorDependencies,
    state: SynchronizedRef.SynchronizedRef<VoiceOrchestratorState>,
  ): VoiceOrchestratorService["prepareManagedTurn"] =>
  (parameters) =>
    SynchronizedRef.modifyEffect(state, (current) =>
      Effect.gen(function* () {
        const active = yield* requireManagedContext(current, parameters);
        if (!(yield* contextIsCurrent(dependencies.database, active.context)))
          return yield* Effect.fail(managedCallConflict());
        const fingerprint = managedFingerprint(parameters);
        const cached = active.calls.get(parameters.toolCallId);
        if (cached !== undefined) {
          if (cached.kind !== "managed" || cached.fingerprint !== fingerprint)
            return yield* Effect.fail(managedCallConflict());
          return [cached.result, current] as const;
        }
        const result = yield* cacheManagedPreview(
          dependencies.database,
          active,
          parameters,
        );
        return [result, current] as const;
      }),
    ).pipe(Effect.flatten);

const managedCapacityError = () =>
  makeNodeRuntimeError(
    "saturated",
    "The managed voice call budget is exhausted.",
  );

const unavailableManagedPreview = Effect.fail(
  makeNodeRuntimeError(
    "storage_conflict",
    "The managed voice preview outcome is unavailable; reconcile before starting another call.",
  ),
);

const cacheManagedPreview = Effect.fn("VoiceOrchestrator.cacheManagedPreview")(
  function* (
    database: VoiceOrchestratorDatabase,
    active: ActiveVoiceContext,
    parameters: ManagedTurnParameters,
  ) {
    if (active.calls.size >= MAX_VOICE_ORCHESTRATOR_TOOL_CALLS)
      return yield* Effect.fail(managedCapacityError());
    const fingerprint = managedFingerprint(parameters);
    const expiresAt =
      (yield* Clock.currentTimeMillis) + VOICE_PI_RELAY_PROOF_TTL_MS;
    // Reserve before storage: failure or interruption must never mint a new
    // proof/deadline for an uncertain write with the same call identifier.
    const reserved: CachedCall = {
      expiresAt,
      fingerprint,
      kind: "managed",
      result: unavailableManagedPreview,
    };
    active.calls.set(parameters.toolCallId, reserved);
    const result = yield* requestManagedPreview(database, active, {
      expiresAt,
      parameters,
    }).pipe(
      Effect.map((preview) => Effect.succeed(preview)),
      Effect.catch((error) => Effect.succeed(Effect.fail(error))),
    );
    active.calls.set(parameters.toolCallId, { ...reserved, result });
    return result;
  },
);

export const makeConfirmManagedTurn =
  (
    dependencies: VoiceOrchestratorDependencies,
    state: SynchronizedRef.SynchronizedRef<VoiceOrchestratorState>,
  ): VoiceOrchestratorService["confirmManagedTurn"] =>
  (parameters) =>
    SynchronizedRef.modifyEffect(state, (current) =>
      Effect.gen(function* () {
        const active = yield* requireManagedContext(current, parameters);
        if (!(yield* contextIsCurrent(dependencies.database, active.context)))
          return yield* Effect.fail(
            makeNodeRuntimeError(
              "storage_conflict",
              "The managed voice Workspace context changed.",
            ),
          );
        const cached = yield* requireManagedCall(active, parameters);
        const result = yield* dependencies.database.dispatchManagedVoiceTurn({
          ...managedAuthorityInput(active, parameters, {
            expiresAt: cached.expiresAt,
            proof: parameters.confirmation.proof,
          }),
          confirmation: parameters.confirmation,
        });
        // Wake on replay too: a prior caller may have stopped after durable enqueue.
        // The existing managed runtime claims queued turns, never replays a claim.
        yield* wakeQueuedTurn(dependencies.pi, parameters.sessionId);
        return [result, current] as const;
      }),
    );

const requireManagedCall = Effect.fn("VoiceOrchestrator.requireManagedCall")(
  function* (active: ActiveVoiceContext, parameters: ManagedTurnParameters) {
    const cached = active.calls.get(parameters.toolCallId);
    if (
      cached?.kind !== "managed" ||
      cached.fingerprint !== managedFingerprint(parameters)
    )
      return yield* Effect.fail(managedCallConflict());
    if (cached.expiresAt <= (yield* Clock.currentTimeMillis))
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The managed voice preview has expired.",
        ),
      );
    yield* cached.result;
    return cached;
  },
);
