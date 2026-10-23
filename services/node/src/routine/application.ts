import type { Effect } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

import type { RoutineRequest, RoutineResult } from "./contract.js";
import type { RoutineDatabaseOperations } from "./database-operations.js";

const OPERATOR_ACTOR_ID = "actor_local_user";

/**
 * Precondition: the transport authenticated the operator and the role gate
 * admitted the method. The store enforces the preview, the confirmation and
 * the compare-and-set.
 */
export const executeRoutineRequest = (
  database: RoutineDatabaseOperations,
  request: RoutineRequest,
): Effect.Effect<RoutineResult, NodeRuntimeError> =>
  database.executeRoutineRequest(OPERATOR_ACTOR_ID, request);
