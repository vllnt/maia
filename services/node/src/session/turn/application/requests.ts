import type {
  LocalNodeRequestPayload,
  TurnInterruptResult,
  TurnResult,
  TurnSendResult,
  TurnSteerResult,
} from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";

import type { ExecutorRegistry } from "../../../harness/conversation/index.js";
import type { PiManagedRuntimeService } from "../../../harness/pi-managed/index.js";
import {
  fenceUnknownOutcome,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../../storage/database/index.js";
import {
  denyHostSession,
  requireOperatorForHostSession,
} from "../../host-authority/index.js";
import {
  type TurnInterruptClaim,
  turnInterruptRequestDigest,
  turnSendRequestDigest,
  turnSendResultFromCommand,
} from "../storage/index.js";

import {
  cancelQueuedTurnRequest,
  LOCAL_USER_ACTOR_ID,
  type TurnQueueDatabase,
} from "./queue.js";
import { waitTurns } from "./wait.js";

type TurnRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | "turn.cancel"
      | "turn.interrupt"
      | "turn.queue.list"
      | "turn.send"
      | "turn.show"
      | "turn.steer"
      | "turn.wait";
  }
>;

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
  | "showSession"
  | "showTurn"
> &
  Partial<Pick<NodeDatabaseResource, "readSessionIdentity">> &
  TurnQueueDatabase;

type TurnInterruptRuntime = {
  readonly interruptRunningTurn: (input: {
    readonly runtimeTurnId: string;
    readonly sessionId: string;
  }) => Effect.Effect<{ readonly acknowledged: true }, NodeRuntimeError>;
};

export type TurnRequestServices = {
  readonly database: TurnRequestDatabase;
  readonly executors?: ExecutorRegistry;
  /** Refuses a new turn when the host lacks memory; replays and interrupts never pass it. */
  readonly memoryHeadroom?: Effect.Effect<void, NodeRuntimeError>;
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
    const { executor } = (yield* services.database.showSession(sessionId))
      .session;
    if (executor === undefined || services.executors === undefined)
      return yield* Effect.fail(
        turnUnavailable(
          executor === undefined
            ? "Legacy Session turns cannot be mutated by this node."
            : "The Session executor runtime is not enabled by this node.",
        ),
      );
    return yield* services.executors.runtime(executor.kind);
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
  if (identity.runtime === EXECUTOR_IDS.pi && identity.profile === "pi-rpc") {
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
  actorId: string,
) {
  const existing = yield* database.findCommand({
    actorId,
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
  actorId: string,
) {
  const existing = yield* findPersistedTurnSend(database, request, actorId);
  if (existing !== undefined) return existing;
  return yield* database.sendTurn({
    actorId,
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

/**
 * Selects the runtime that will run a turn queued outside turn.send, such as
 * a Run ledger dispatch. Call it before queueing, as turn.send does, so a
 * Node without that runtime refuses the work instead of leaving it queued.
 */
export const selectSessionTurnRuntime = Effect.fn("Turn.selectDispatchRuntime")(
  function* (services: TurnRequestServices, sessionId: string) {
    yield* denyHostSession(services.database, sessionId);
    return yield* selectTurnRuntime(services, sessionId);
  },
);

/** Sends a turn as `actorId`: the operator, or a parent Session steering its child (D-151). */
export const sendTurnRequest = Effect.fn("Turn.send")(function* (
  services: TurnRequestServices,
  request: Extract<TurnRequest, { readonly method: "turn.send" }>,
  actorId: string = LOCAL_USER_ACTOR_ID,
) {
  yield* requireOperatorForHostSession(
    services.database,
    request.parameters.sessionId,
    actorId,
  );
  const replayed = yield* findPersistedTurnSend(
    services.database,
    request,
    actorId,
  );
  if (replayed !== undefined) return replayed;
  const runtime = yield* selectTurnRuntime(
    services,
    request.parameters.sessionId,
  );
  yield* services.memoryHeadroom ?? Effect.void;
  const result = yield* persistOrReplayTurn(
    services.database,
    request,
    actorId,
  );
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

type SteerRequest = Extract<TurnRequest, { readonly method: "turn.steer" }>;
type SendRequest = Extract<TurnRequest, { readonly method: "turn.send" }>;

/** How the Session's executor takes a steer; fails naming the executor and the capability it lacks. */
const steerPath = Effect.fn("Turn.steerPath")(function* (
  services: TurnRequestServices,
  sessionId: string,
) {
  const { executor } = (yield* services.database.showSession(sessionId))
    .session;
  if (executor === undefined || services.executors === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This node steers a Session that has an executor.",
      ),
    );
  return yield* services.executors.path(executor.kind, "steer");
});

/**
 * A steer needs a running turn. A retry finds its turn already interrupted,
 * so a recorded send of the same command also passes.
 */
const requireRunningOrReplayed = Effect.fn("Turn.steerRequireRunning")(
  function* (
    database: TurnRequestDatabase,
    turn: TurnSendResult["turn"],
    send: SendRequest,
  ) {
    if (turn.state === "running") return;
    const recorded = yield* findPersistedTurnSend(
      database,
      send,
      LOCAL_USER_ACTOR_ID,
    );
    if (recorded === undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          `The turn is ${turn.state}, not running: send a turn to the Session instead of steering.`,
        ),
      );
  },
);

/**
 * Steers a running turn. The executor's declarations pick the path, or the
 * request fails naming the executor and the capability it lacks. Without a
 * native steer the Node sends the new input as the next turn, then interrupts
 * the running one, so the input survives a failed interrupt and no turn runs
 * twice. A retry with the same command ID replays both steps.
 */
const steerTurnRequest = Effect.fn("Turn.steer")(function* (
  services: TurnRequestServices,
  request: SteerRequest,
): Effect.fn.Return<TurnSteerResult, NodeRuntimeError> {
  const { commandId, expectedRevision, input, turnId } = request.parameters;
  const { turn } = yield* services.database.showTurn(turnId);
  const path = yield* steerPath(services, turn.sessionId);
  const send: SendRequest = {
    method: "turn.send",
    parameters: {
      commandId: `${commandId}.send`,
      expectedRevision,
      input,
      sessionId: turn.sessionId,
    },
  };
  yield* requireRunningOrReplayed(services.database, turn, send);
  const sent = yield* sendTurnRequest(services, send);
  const { turn: source } = yield* interruptTurnRequest(services, {
    method: "turn.interrupt",
    parameters: {
      commandId: `${commandId}.interrupt`,
      expectedRevision: sent.turn.sessionRevision,
      turnId,
    },
  });
  return { ...sent, method: "turn.steer", path, source };
});

const showTurnRequest = Effect.fn("Turn.show")(function* (
  services: TurnRequestServices,
  request: Extract<TurnRequest, { readonly method: "turn.show" }>,
) {
  const result = yield* services.database.showTurn(request.parameters.turnId);
  yield* requireReadableSession(services, result.turn.sessionId);
  return result;
});

export const executeTurnRequest = Effect.fn("Turn.executeRequest")(function* (
  services: TurnRequestServices,
  request: TurnRequest,
): Effect.fn.Return<TurnResult, NodeRuntimeError> {
  switch (request.method) {
    case "turn.cancel":
      return yield* cancelQueuedTurnRequest(
        services.database,
        request.parameters,
      );
    case "turn.interrupt":
      return yield* interruptTurnRequest(services, request);
    case "turn.queue.list":
      return yield* services.database.readTurnQueue(
        request.parameters.sessionId,
      );
    case "turn.send":
      return yield* sendTurnRequest(services, request, LOCAL_USER_ACTOR_ID);
    case "turn.show":
      return yield* showTurnRequest(services, request);
    case "turn.steer":
      return yield* steerTurnRequest(services, request);
    case "turn.wait":
      return yield* waitTurns(services.database, request.parameters);
  }
});
