import type { MigrationPlanCheckResult } from "@maiaos/protocol";
import { Effect } from "effect";

import { RepositoryInspector } from "../project-workspace/repository/index.js";
import type { NodeRuntimeError } from "../runtime/errors/index.js";

import { checkMigrationPlan, type MigrationCheckServices } from "./check.js";
import type { MigrationRequest } from "./contract.js";

/** An import creates as the local person, as each class's own create does. */
const LOCAL_USER_ACTOR_ID = "actor_local_user";

/**
 * Precondition: the transport authenticated the operator and the role gate
 * admitted the method. The check reaches the repository inspector a
 * Project's registration uses, and writes nothing.
 */
export const executeMigrationRequest = (
  services: Omit<MigrationCheckServices, "inspect">,
  request: MigrationRequest,
): Effect.Effect<
  MigrationPlanCheckResult,
  NodeRuntimeError,
  RepositoryInspector
> =>
  Effect.gen(function* () {
    const inspector = yield* RepositoryInspector;
    return yield* checkMigrationPlan(
      { ...services, inspect: inspector.inspect },
      LOCAL_USER_ACTOR_ID,
      request.parameters,
    );
  });
