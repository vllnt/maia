import { createHash } from "node:crypto";

import {
  inspectOrchestrationRunCreateAdmission,
  type LocalNodeRequestPayload,
  type OrchestrationResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { NodeDatabaseOperations } from "../storage/database/operations/index.js";

/** The local-v1 terminal Run; the Run ledger has its own scope. */
type OrchestrationRequest = Exclude<
  Extract<LocalNodeRequestPayload, { readonly method: `run.${string}` }>,
  { readonly method: `run.ledger.${string}` }
>;

const LOCAL_USER_ACTOR_ID = "actor_local_user";

const requestDigest = (request: OrchestrationRequest): string =>
  createHash("sha256")
    .update(JSON.stringify([request.method, request.parameters]))
    .digest("hex");

const listRuns = Effect.fn("Orchestration.listRuns")(function* (
  database: NodeDatabaseOperations,
  request: Extract<OrchestrationRequest, { readonly method: "run.list" }>,
) {
  return yield* database.listOrchestrationRuns(request.parameters);
});

const listTasks = Effect.fn("Orchestration.listTasks")(function* (
  database: NodeDatabaseOperations,
  request: Extract<OrchestrationRequest, { readonly method: "run.task.list" }>,
): Effect.fn.Return<
  Extract<OrchestrationResult, { readonly method: "run.task.list" }>,
  NodeRuntimeError
> {
  return yield* database.listOrchestrationTasks(request.parameters);
});

const showTask = Effect.fn("Orchestration.showTask")(function* (
  database: NodeDatabaseOperations,
  request: Extract<OrchestrationRequest, { readonly method: "run.task.show" }>,
): Effect.fn.Return<
  Extract<OrchestrationResult, { readonly method: "run.task.show" }>,
  NodeRuntimeError
> {
  return yield* database.showOrchestrationTask(request.parameters);
});

const showDispatch = Effect.fn("Orchestration.showDispatch")(function* (
  database: NodeDatabaseOperations,
  request: Extract<
    OrchestrationRequest,
    { readonly method: "run.dispatch.show" }
  >,
): Effect.fn.Return<
  Extract<OrchestrationResult, { readonly method: "run.dispatch.show" }>,
  NodeRuntimeError
> {
  return yield* database.showOrchestrationDispatch(request.parameters);
});

const createRun = Effect.fn("Orchestration.createRun")(function* (
  database: NodeDatabaseOperations,
  request: Extract<OrchestrationRequest, { readonly method: "run.create" }>,
) {
  const admission = yield* Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "storage_conflict",
        "The orchestration Run graph or aggregate byte admission is invalid.",
      ),
    try: () => inspectOrchestrationRunCreateAdmission(request.parameters),
  });
  const digest = createHash("sha256")
    .update(JSON.stringify([request.method, admission.parametersJson]))
    .digest("hex");
  return yield* database.createOrchestrationRun({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: request.parameters,
    requestDigest: digest,
  });
});

type QuestionRequest = Extract<
  OrchestrationRequest,
  { readonly method: `run.question.${string}` }
>;

const acknowledgeDelivery = Effect.fn("Orchestration.acknowledgeDelivery")(
  function* (
    database: NodeDatabaseOperations,
    request: Extract<
      OrchestrationRequest,
      { readonly method: "run.inbox.ack" }
    >,
  ) {
    return yield* database.acknowledgeOrchestrationDelivery({
      actorId: LOCAL_USER_ACTOR_ID,
      parameters: request.parameters,
      requestDigest: requestDigest(request),
    });
  },
);

const settleDispatch = Effect.fn("Orchestration.settleDispatch")(function* (
  database: NodeDatabaseOperations,
  request: Extract<
    OrchestrationRequest,
    { readonly method: "run.dispatch.settle-terminal" }
  >,
) {
  return yield* database.settleOrchestrationDispatchTerminal({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: request.parameters,
    requestDigest: requestDigest(request),
  });
});

const executeQuestionRequest = Effect.fn("Orchestration.executeQuestion")(
  function* (database: NodeDatabaseOperations, request: QuestionRequest) {
    switch (request.method) {
      case "run.question.open":
        return yield* database.openOrchestrationQuestion({
          actorId: LOCAL_USER_ACTOR_ID,
          parameters: request.parameters,
          requestDigest: requestDigest(request),
        });
      case "run.question.reply":
        return yield* database.replyOrchestrationQuestion({
          actorId: LOCAL_USER_ACTOR_ID,
          parameters: request.parameters,
          requestDigest: requestDigest(request),
        });
      case "run.question.cancel":
        return yield* database.cancelOrchestrationQuestion({
          actorId: LOCAL_USER_ACTOR_ID,
          parameters: request.parameters,
          requestDigest: requestDigest(request),
        });
    }
  },
);

export const executeOrchestrationRequest = Effect.fn(
  "Orchestration.executeRequest",
)(function* (
  database: NodeDatabaseOperations,
  request: OrchestrationRequest,
): Effect.fn.Return<OrchestrationResult, NodeRuntimeError> {
  switch (request.method) {
    case "run.create":
      return yield* createRun(database, request);
    case "run.list":
      return yield* listRuns(database, request);
    case "run.task.list":
      return yield* listTasks(database, request);
    case "run.task.show":
      return yield* showTask(database, request);
    case "run.dispatch.show":
      return yield* showDispatch(database, request);
    case "run.show":
      return yield* database.showOrchestrationRun(request.parameters.runId);
    case "run.inbox.check":
      return yield* database.checkOrchestrationInbox(request.parameters);
    case "run.inbox.ack":
      return yield* acknowledgeDelivery(database, request);
    case "run.question.cancel":
    case "run.question.open":
    case "run.question.reply":
      return yield* executeQuestionRequest(database, request);
    case "run.dispatch.settle-terminal":
      return yield* settleDispatch(database, request);
  }
});
