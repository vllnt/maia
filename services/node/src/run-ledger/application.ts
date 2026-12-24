import { Effect, Option, Random } from "effect";

import type {
  ExecutorRegistry,
  PiManagedRuntimeService,
} from "../harness/conversation/index.js";
import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  admitGoalBudget,
  checkTurnText,
  selectSessionTurnRuntime,
  wakeQueuedTurn,
} from "../session/index.js";
import type { NodeDatabaseOperations } from "../storage/database/operations/index.js";

import {
  runLedgerCommandIdentity,
  type RunLedgerMutationRequest,
  type RunLedgerRequest,
  type RunLedgerResult,
} from "./contract.js";
import type { RunLedgerIdentifiers } from "./journal.js";
import type { RunLedgerStore } from "./store.js";

export type RunLedgerServices = {
  readonly database: NodeDatabaseOperations & {
    readonly runLedger: RunLedgerStore;
  };
  readonly executors?: ExecutorRegistry;
  /** Refuses a new dispatch when the host lacks memory. */
  readonly memoryHeadroom?: Effect.Effect<void, NodeRuntimeError>;
  readonly pi?: Pick<
    PiManagedRuntimeService,
    "interruptRunningTurn" | "wakeSession"
  >;
  readonly profile: string;
};

const HEX_DIGITS = "0123456789abcdef";

/** `<prefix>_<32 hex digits>` drawn from Effect's `Random`, seedable in tests. */
const compactId = (prefix: string): Effect.Effect<string> =>
  Effect.map(
    Effect.forEach(Array.from({ length: 32 }), () =>
      Random.nextIntBetween(0, 15),
    ),
    (digits) =>
      `${prefix}_${digits.map((digit) => HEX_DIGITS.charAt(digit)).join("")}`,
  );

const identifiersFor = (
  request: RunLedgerMutationRequest,
): Effect.Effect<RunLedgerIdentifiers> =>
  Effect.all({
    dispatchId: compactId("dispatch"),
    runId: compactId("run"),
    taskIds: Effect.forEach(
      request.method === "run.ledger.create" ? request.parameters.tasks : [],
      () => compactId("task"),
    ),
  });

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "The Run ledger requires an authenticated operator without an Invocation attachment.",
  );

const isMutation = (
  request: RunLedgerRequest,
): request is RunLedgerMutationRequest =>
  request.method === "run.ledger.create" ||
  request.method === "run.ledger.task.dispatch" ||
  request.method === "run.ledger.task.settle";

type DispatchRequest = Extract<
  RunLedgerMutationRequest,
  { readonly method: "run.ledger.task.dispatch" }
>;

/**
 * Like turn.send: a recorded dispatch replays whatever runtime this Node has;
 * for a new one, a Node that cannot run the Session's turn refuses it before
 * it records anything.
 */
const dispatchRuntime = Effect.fn("RunLedger.dispatchRuntime")(function* (
  services: RunLedgerServices,
  actorId: string,
  request: DispatchRequest,
) {
  const selected = selectSessionTurnRuntime(
    services,
    request.parameters.sessionId,
  );
  const recorded = yield* services.database.findCommand(
    runLedgerCommandIdentity(actorId, request),
  );
  if (recorded !== undefined)
    return yield* Effect.option(selected).pipe(
      Effect.map(Option.getOrUndefined),
    );
  const runtime = yield* selected;
  yield* services.memoryHeadroom ?? Effect.void;
  yield* admitGoalBudget(services, request.parameters.sessionId, actorId);
  return runtime;
});

/**
 * Precondition: the Node transport authenticated the profile's operator.
 * Worker Sessions get a role-scoped credential in S18; until then an attached
 * principal cannot read or change the ledger.
 */
export const executeRunLedgerRequest = Effect.fn("RunLedger.executeRequest")(
  function* (
    services: RunLedgerServices,
    request: RunLedgerRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<RunLedgerResult, NodeRuntimeError> {
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(services.profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    const store = services.database.runLedger;
    if (!isMutation(request)) return yield* store.read(request);
    const runtime =
      request.method === "run.ledger.task.dispatch"
        ? yield* dispatchRuntime(services, client.actorId, request)
        : undefined;
    const result = yield* store.mutate({
      actorId: client.actorId,
      ids: yield* identifiersFor(request),
      request,
      turnText: (kind, text) => checkTurnText(services.executors, kind, text),
    });
    if (runtime !== undefined && result.method === "run.ledger.task.dispatch")
      yield* wakeQueuedTurn(runtime, result.turn.sessionId);
    return result;
  },
);
