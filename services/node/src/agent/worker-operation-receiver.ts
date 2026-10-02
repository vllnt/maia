import type { SessionShowResult } from "@maiaos/protocol";
import {
  type AgentWorkerOperationRequest,
  agentWorkerOperationRequestSchema,
  agentWorkerOperationResponseSchema,
} from "@maiaos/protocol/agent-definition";
import { Deferred, Effect, Option, Semaphore } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import type { AgentPermissionDatabaseOperations } from "./permission-database-operations.js";
import type { AgentWorkerReadBinding } from "./permission-storage.js";

const unavailable = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "The Agent worker owner is unavailable.",
  );
const decodeRequest = (frame: string) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "frame_invalid",
        "The Agent worker operation request is invalid.",
      ),
    try: () => {
      if (Buffer.byteLength(frame, "utf8") > 1024)
        throw new Error("frame exceeds limit");
      return agentWorkerOperationRequestSchema.parse(JSON.parse(frame));
    },
  });
const encodeResponse = (
  request: AgentWorkerOperationRequest,
  result: SessionShowResult,
) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "storage_corrupt",
        "The Agent worker operation response is invalid.",
      ),
    try: () =>
      agentWorkerOperationResponseSchema.parse({
        requestId: request.requestId,
        result,
        schemaVersion: "maia.agent-worker-operation/v1",
      }),
  });

const makeOwner = Effect.gen(function* () {
  const permit = yield* Semaphore.make(1);
  const ownerClosed = yield* Deferred.make<
    never,
    ReturnType<typeof makeNodeRuntimeError>
  >();
  let closed = false;
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closed = true;
    }).pipe(
      Effect.andThen(Deferred.fail(ownerClosed, unavailable())),
      Effect.andThen(permit.withPermit(Effect.void)),
    ),
  );
  return { isClosed: () => closed, ownerClosed, permit };
});

const saturated = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "saturated",
      "The Agent worker operation receiver is busy.",
    ),
  );

// The enclosing Node owner scope is the fence. This staged receiver has no
// listener or bearer credential; the managed-process adapter creates it inside
// the exact worker lifetime and never exposes the binding to caller input.
export const makeAgentWorkerOperationReceiver = Effect.fn(
  "AgentWorker.receiver",
)(function* (
  database: Pick<AgentPermissionDatabaseOperations, "dispatchAgentSessionShow">,
  input: AgentWorkerReadBinding,
) {
  const owner = yield* makeOwner;
  const binding = { ...input, definitionRef: { ...input.definitionRef } };
  return {
    dispatch: Effect.fn("AgentWorker.dispatch")(
      function* (frame: string) {
        if (owner.isClosed()) return yield* Effect.fail(unavailable());
        const request = yield* decodeRequest(frame);
        const result = yield* Effect.raceFirst(
          database.dispatchAgentSessionShow(binding),
          Deferred.await(owner.ownerClosed),
        );
        if (owner.isClosed()) return yield* Effect.fail(unavailable());
        return yield* encodeResponse(request, result);
      },
      owner.permit.withPermitsIfAvailable(1),
      Effect.flatMap(
        Option.match({
          onNone: saturated,
          onSome: Effect.succeed,
        }),
      ),
    ),
  };
});
