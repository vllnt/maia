import type { TurnInterruptResult } from "@maiaos/protocol";
import { Effect } from "effect";

import {
  fenceUnknownOutcome,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import {
  type TurnInterruptClaim,
  turnInterruptRequestDigest,
} from "../../storage/index.js";

import {
  LOCAL_USER_ACTOR_ID,
  type SelectedTurnRuntime,
  selectTurnRuntime,
  type TurnRequest,
  type TurnRequestDatabase,
  type TurnRequestServices,
} from "./runtime/index.js";

const publicTurnInterruptResult = (
  delivery: "duplicate" | "new",
  command: {
    readonly receipt: TurnInterruptResult["receipt"];
    readonly turn: TurnInterruptResult["turn"];
  },
): TurnInterruptResult => ({
  delivery,
  method: "turn.interrupt",
  receipt: command.receipt,
  turn: command.turn,
});

const currentPublicTurnInterrupt = Effect.fn("Turn.interrupt.current")(
  function* (
    database: TurnRequestDatabase,
    commandId: string,
    delivery: "duplicate" | "new",
  ): Effect.fn.Return<TurnInterruptResult, NodeRuntimeError> {
    const current = yield* database.readTurnInterrupt(commandId);
    return publicTurnInterruptResult(delivery, current);
  },
);

const resolveNotDispatchableInterrupt = Effect.fn(
  "Turn.interrupt.notDispatchable",
)(function* (
  database: TurnRequestDatabase,
  claim: Extract<TurnInterruptClaim, { readonly kind: "not-dispatchable" }>,
  delivery: "duplicate" | "new",
): Effect.fn.Return<TurnInterruptResult, NodeRuntimeError> {
  if (claim.reason === "not-running") {
    const settled = yield* database.settleTurnInterrupt(claim.commandId);
    return publicTurnInterruptResult(delivery, settled);
  }
  return yield* currentPublicTurnInterrupt(database, claim.commandId, delivery);
});

const unknownInterruptFailure = () =>
  makeNodeRuntimeError(
    "outcome_unknown",
    "The turn interrupt outcome is unknown.",
  );

const finishAcknowledgedInterrupt = Effect.fn("Turn.interrupt.acknowledge")(
  function* (
    database: TurnRequestDatabase,
    commandId: string,
    delivery: "duplicate" | "new",
  ): Effect.fn.Return<TurnInterruptResult, NodeRuntimeError> {
    const current = yield* database.readTurnInterrupt(commandId);
    if (current.turn.state === "running") {
      return publicTurnInterruptResult(delivery, current);
    }
    const settled = yield* database.settleTurnInterrupt(commandId);
    return publicTurnInterruptResult(delivery, settled);
  },
);

type ClaimedInterruptInput = {
  readonly claim: Extract<TurnInterruptClaim, { readonly kind: "claimed" }>;
  readonly delivery: "duplicate" | "new";
  readonly runtime: SelectedTurnRuntime;
  readonly services: TurnRequestServices;
};

const dispatchClaimedTurnInterrupt = Effect.fn("Turn.interrupt.dispatch")(
  function* (
    input: ClaimedInterruptInput,
  ): Effect.fn.Return<TurnInterruptResult, NodeRuntimeError> {
    const dispatched = Effect.gen(function* () {
      yield* input.runtime.interruptRunningTurn({
        runtimeTurnId: input.claim.runtimeTurnId,
        sessionId: input.claim.sessionId,
      });
      yield* input.services.database.acknowledgeTurnInterrupt(
        input.claim.commandId,
      );
      return yield* finishAcknowledgedInterrupt(
        input.services.database,
        input.claim.commandId,
        input.delivery,
      );
    });
    return yield* fenceUnknownOutcome(
      Effect.mapError(dispatched, () => unknownInterruptFailure()),
      () =>
        input.services.database.fenceTurnInterruptUnknown(
          input.claim.commandId,
        ),
    );
  },
);

export const hasPersistedTurnInterrupt = Effect.fn(
  "Turn.interrupt.hasPersisted",
)(function* (
  database: TurnRequestDatabase,
  request: Extract<TurnRequest, { readonly method: "turn.interrupt" }>,
) {
  const existing = yield* database.findCommand({
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: request.parameters.commandId,
    method: request.method,
    requestDigest: turnInterruptRequestDigest(request.parameters),
  });
  return existing !== undefined;
});

const selectInterruptRuntime = (
  services: TurnRequestServices,
  turnId: string,
): Effect.Effect<SelectedTurnRuntime, NodeRuntimeError> =>
  services.database
    .showTurn(turnId)
    .pipe(
      Effect.flatMap((turn) =>
        selectTurnRuntime(services, turn.turn.sessionId),
      ),
    );

const selectPersistedInterruptRuntime = Effect.fn(
  "Turn.interrupt.selectPersistedRuntime",
)(function* (
  services: TurnRequestServices,
  commandId: string,
): Effect.fn.Return<SelectedTurnRuntime | undefined, NodeRuntimeError> {
  const command = yield* services.database.readTurnInterrupt(commandId);
  if (command.phase !== "prepared" || !command.nativeRequired) return;
  return yield* selectTurnRuntime(services, command.turn.sessionId);
});

const prepareAndClaimTurnInterrupt = Effect.fn(
  "Turn.interrupt.prepareAndClaim",
)(function* (
  database: TurnRequestDatabase,
  request: Extract<TurnRequest, { readonly method: "turn.interrupt" }>,
) {
  const prepared = yield* database.prepareTurnInterrupt({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: request.parameters,
    requestDigest: turnInterruptRequestDigest(request.parameters),
  });
  const claim = yield* database.claimPreparedTurnInterrupt(
    request.parameters.commandId,
  );
  return { claim, delivery: prepared.delivery } as const;
});

type ResolveInterruptClaimInput = {
  readonly claim: TurnInterruptClaim;
  readonly delivery: "duplicate" | "new";
  readonly runtime?: SelectedTurnRuntime;
  readonly services: TurnRequestServices;
};

const resolveInterruptClaim = Effect.fn("Turn.interrupt.resolveClaim")(
  function* ({
    claim,
    delivery,
    runtime,
    services,
  }: ResolveInterruptClaimInput): Effect.fn.Return<
    TurnInterruptResult,
    NodeRuntimeError
  > {
    if (claim.kind !== "claimed") {
      return yield* resolveNotDispatchableInterrupt(
        services.database,
        claim,
        delivery,
      );
    }
    if (runtime === undefined) {
      yield* services.database.fenceTurnInterruptUnknown(claim.commandId);
      return yield* Effect.fail(unknownInterruptFailure());
    }
    return yield* dispatchClaimedTurnInterrupt({
      claim,
      delivery,
      runtime,
      services,
    });
  },
);

export const interruptTurnRequest = Effect.fn("Turn.interrupt")(function* (
  services: TurnRequestServices,
  request: Extract<TurnRequest, { readonly method: "turn.interrupt" }>,
): Effect.fn.Return<TurnInterruptResult, NodeRuntimeError> {
  const replayed = yield* hasPersistedTurnInterrupt(services.database, request);
  const runtime = replayed
    ? yield* selectPersistedInterruptRuntime(
        services,
        request.parameters.commandId,
      )
    : yield* selectInterruptRuntime(services, request.parameters.turnId);
  const { claim, delivery } = yield* prepareAndClaimTurnInterrupt(
    services.database,
    request,
  );
  return yield* resolveInterruptClaim({
    claim,
    delivery,
    ...(runtime === undefined ? {} : { runtime }),
    services,
  });
});
