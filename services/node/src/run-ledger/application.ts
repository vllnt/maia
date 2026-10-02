import { Effect, Random } from "effect";

import type { ExecutorRuntimes } from "../harness/conversation/index.js";
import type { PiManagedRuntimeService } from "../harness/pi-managed/index.js";
import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { selectSessionTurnRuntime, wakeQueuedTurn } from "../session/index.js";
import type { NodeDatabaseResource } from "../storage/database/index.js";

import type {
  RunLedgerMutationRequest,
  RunLedgerRequest,
  RunLedgerResult,
} from "./contract.js";
import type { RunLedgerIdentifiers } from "./journal.js";

export type RunLedgerServices = {
  readonly database: NodeDatabaseResource;
  readonly executors?: ExecutorRuntimes;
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
    // Like turn.send: a Node that cannot run the Session's turn refuses the
    // dispatch before it records anything.
    const runtime =
      request.method === "run.ledger.task.dispatch"
        ? yield* selectSessionTurnRuntime(
            services,
            request.parameters.sessionId,
          )
        : undefined;
    const result = yield* store.mutate({
      actorId: client.actorId,
      ids: yield* identifiersFor(request),
      request,
    });
    if (runtime !== undefined && result.method === "run.ledger.task.dispatch")
      yield* wakeQueuedTurn(runtime, result.turn.sessionId);
    return result;
  },
);
