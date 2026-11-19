import { Effect } from "effect";

import type { ExecutorRegistry } from "../harness/registry/index.js";
import type { NodeRuntimeError } from "../runtime/errors/index.js";

import type { RoutineRequest, RoutineResult } from "./contract.js";
import type { RoutineDatabaseOperations } from "./database-operations.js";

const OPERATOR_ACTOR_ID = "actor_local_user";

/**
 * Precondition: the transport authenticated the operator and the role gate
 * admitted the method. The store enforces the preview, the confirmation and
 * the compare-and-set. A preview whose template runs on an executor this Node
 * did not register fails with the registry's error before anyone confirms it.
 */
export const executeRoutineRequest = (
  database: RoutineDatabaseOperations,
  executors: Pick<ExecutorRegistry<unknown>, "runtime"> | undefined,
  request: RoutineRequest,
): Effect.Effect<RoutineResult, NodeRuntimeError> =>
  Effect.gen(function* () {
    if (
      executors !== undefined &&
      request.method === "routine.create.preview"
    ) {
      const executor = yield* database.templateExecutor(
        request.parameters.template,
      );
      if (executor !== undefined) yield* executors.runtime(executor);
    }
    return yield* database.executeRoutineRequest(OPERATOR_ACTOR_ID, request);
  });
