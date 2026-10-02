import type {
  LocalNodeRequestPayload,
  TurnInterruptResult,
  TurnResult,
} from "@maiaos/protocol";
import { Effect, Exit } from "effect";

import type { ExecutorRuntimes } from "../../../harness/conversation/index.js";
import type { PiManagedRuntimeService } from "../../../harness/pi-managed/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../../storage/database/index.js";
import {
  type TurnInterruptClaim,
  turnInterruptRequestDigest,
  turnSendRequestDigest,
  turnSendResultFromCommand,
} from "../storage/index.js";

import { waitTurns } from "./wait.js";

type TurnRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method: "turn.interrupt" | "turn.send" | "turn.show" | "turn.wait";
  }
>;

const LOCAL_USER_ACTOR_ID = "actor_local_user";

type TurnRequestDatabase = Pick<
  NodeDatabaseResource,
  | "acknowledgeTurnInterrupt"
  | "claimPreparedTurnInterrupt"
  | "fenceTurnInterruptUnknown"
  | "findCommand"
  | "prepareTurnInterrupt"
  | "readTurnInterrupt"
  | "sendTurn"
  | "settleTurnInterrupt"
  | "showTurn"
> &
  Partial<Pick<NodeDatabaseResource, "readSessionIdentity" | "showSession">>;

type TurnInterruptRuntime = {
  readonly interruptRunningTurn: (input: {
    readonly runtimeTurnId: string;
    readonly sessionId: string;
  }) => Effect.Effect<{ readonly acknowledged: true }, NodeRuntimeError>;
};

export type TurnRequestServices = {
  readonly database: TurnRequestDatabase;
  readonly executors?: ExecutorRuntimes;
  readonly pi?: Pick<
    PiManagedRuntimeService,
    "interruptRunningTurn" | "wakeSession"
  >;
};

type SelectedTurnRuntime = {
  readonly interruptRunningTurn: TurnInterruptRuntime["interruptRunningTurn"];
  readonly wakeSession: (
    sessionId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

const turnUnavailable = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("command_not_implemented", message);
const runtimeSelectionUnavailable = () =>
  turnUnavailable("Turn runtime selection is not available from this node.");
const managedPiUnavailable = () =>
  turnUnavailable("Managed Pi turns are not enabled by this node.");

const selectExecutorRuntime = Effect.fn("Turn.selectExecutorRuntime")(
  function* (
    services: TurnRequestServices,
    sessionId: string,
  ): Effect.fn.Return<SelectedTurnRuntime, NodeRuntimeError> {
    const showSession = services.database.showSession;
    const executor =
      showSession === undefined
        ? undefined
        : (yield* showSession(sessionId)).session.executor;
    const runtime =
      executor === undefined ? undefined : services.executors?.(executor.kind);
    if (runtime !== undefined) return runtime;
    return yield* Effect.fail(
      turnUnavailable(
        executor === undefined
          ? "Legacy Session turns cannot be mutated by this node."
          : "The Session executor runtime is not enabled by this node.",
      ),
    );
  },
);

const selectTurnRuntime = Effect.fn("Turn.selectRuntime")(function* (
  services: TurnRequestServices,
  sessionId: string,
): Effect.fn.Return<SelectedTurnRuntime, NodeRuntimeError> {
  const readSessionIdentity = services.database.readSessionIdentity;
  if (readSessionIdentity === undefined)
    return yield* Effect.fail(runtimeSelectionUnavailable());
  const identity = yield* readSessionIdentity(sessionId);
  if (identity.runtime === "pi" && identity.profile === "pi-rpc") {
    const pi = services.pi;
    if (pi !== undefined) return pi;
    return yield* Effect.fail(managedPiUnavailable());
  }
  return yield* selectExecutorRuntime(services, sessionId);
});

const requireReadableSession = Effect.fn("Turn.requireReadableSession")(
  function* (
    services: TurnRequestServices,
    sessionId: string,
  ): Effect.fn.Return<void, NodeRuntimeError> {
    const readSessionIdentity = services.database.readSessionIdentity;
    if (readSessionIdentity === undefined) {
      return yield* Effect.fail(runtimeSelectionUnavailable());
    }
    yield* readSessionIdentity(sessionId);
  },
);

const decodePersistedTurnSend = Effect.fn("Turn.decodePersistedSend")(
  (
    commandId: string,
    persisted: Parameters<typeof turnSendResultFromCommand>[1],
  ) =>
    Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted turn-send result is invalid.",
        ),
      try: () => turnSendResultFromCommand(commandId, persisted),
    }),
);

const findPersistedTurnSend = Effect.fn("Turn.findPersistedSend")(function* (
  database: TurnRequestDatabase,
  request: Extract<TurnRequest, { readonly method: "turn.send" }>,
) {
  const existing = yield* database.findCommand({
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: request.parameters.commandId,
    method: request.method,
    requestDigest: turnSendRequestDigest(request.parameters),
  });
  if (existing === undefined) return;
  return yield* decodePersistedTurnSend(request.parameters.commandId, existing);
});

const persistOrReplayTurn = Effect.fn("Turn.persistOrReplay")(function* (
  database: TurnRequestDatabase,
  request: Extract<TurnRequest, { readonly method: "turn.send" }>,
) {
  const existing = yield* findPersistedTurnSend(database, request);
  if (existing !== undefined) return existing;
  return yield* database.sendTurn({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: request.parameters,
    requestDigest: turnSendRequestDigest(request.parameters),
  });
});

export const wakeQueuedTurn = Effect.fn("Turn.wakeQueued")(
  (runtime: Pick<SelectedTurnRuntime, "wakeSession">, sessionId: string) =>
    runtime
      .wakeSession(sessionId)
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            "maia.node.turn_wakeup_unavailable",
            new Map<string, unknown>([["code", error.code]]),
          ),
        ),
      ),
);

const sendTurnRequest = Effect.fn("Turn.send")(function* (
  services: TurnRequestServices,
  request: Extract<TurnRequest, { readonly method: "turn.send" }>,
) {
  const replayed = yield* findPersistedTurnSend(services.database, request);
  if (replayed !== undefined) return replayed;
  const runtime = yield* selectTurnRuntime(
    services,
    request.parameters.sessionId,
  );
  const result = yield* persistOrReplayTurn(services.database, request);
  yield* wakeQueuedTurn(runtime, request.parameters.sessionId);
  return result;
});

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

/**
 * A failed or interrupted dispatch leaves the outcome unknown, so fence it
 * before failing. A fence that cannot persist is the failure the caller sees;
 * `Effect.onExit` would keep the dispatch failure ahead of it.
 */
const fenceUnknownInterrupt = <TValue>(
  database: TurnRequestDatabase,
  commandId: string,
  dispatch: Effect.Effect<TValue, NodeRuntimeError>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.uninterruptibleMask((restore) =>
    restore(dispatch).pipe(
      Effect.exit,
      Effect.flatMap((exit) =>
        Exit.isSuccess(exit)
          ? exit
          : database
              .fenceTurnInterruptUnknown(commandId)
              .pipe(Effect.andThen(exit)),
      ),
    ),
  );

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
    return yield* fenceUnknownInterrupt(
      input.services.database,
      input.claim.commandId,
      Effect.mapError(dispatched, () => unknownInterruptFailure()),
    );
  },
);

const hasPersistedTurnInterrupt = Effect.fn("Turn.interrupt.hasPersisted")(
  function* (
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
  },
);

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

const interruptTurnRequest = Effect.fn("Turn.interrupt")(function* (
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

export const executeTurnRequest = Effect.fn("Turn.executeRequest")(function* (
  services: TurnRequestServices,
  request: TurnRequest,
): Effect.fn.Return<TurnResult, NodeRuntimeError> {
  switch (request.method) {
    case "turn.interrupt":
      return yield* interruptTurnRequest(services, request);
    case "turn.send":
      return yield* sendTurnRequest(services, request);
    case "turn.show": {
      const result = yield* services.database.showTurn(
        request.parameters.turnId,
      );
      yield* requireReadableSession(services, result.turn.sessionId);
      return result;
    }
    case "turn.wait":
      return yield* waitTurns(services.database, request.parameters);
  }
});
