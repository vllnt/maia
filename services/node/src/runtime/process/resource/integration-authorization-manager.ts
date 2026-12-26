import { Effect, type Scope } from "effect";

import type { NodeRuntimeError } from "../../errors/index.js";

import type { ProcessResourceManagerService } from "./contract/index.js";
import { withVendorIntegrationDatabase } from "./integration-authorization-manager/index.js";
import {
  checkProcessTreeContainment,
  type ProcessTreeContainmentChecker,
} from "./tree/index.js";

/**
 * Routes every vendor CLI launch (Codex, Claude Code) through that vendor's
 * active integration authorization and a single-dispatch durable permit.
 */
export const withVendorIntegrationAuthorization = (input: {
  /** Checks a recorded tree after a crash; tests supply a deterministic one. */
  readonly checkContainment?: ProcessTreeContainmentChecker;
  readonly databasePath: string;
  readonly enabled: boolean;
  readonly manager: ProcessResourceManagerService;
}): Effect.Effect<
  ProcessResourceManagerService,
  NodeRuntimeError,
  Scope.Scope
> =>
  input.enabled
    ? withVendorIntegrationDatabase({
        checkContainment: input.checkContainment ?? checkProcessTreeContainment,
        databasePath: input.databasePath,
        manager: input.manager,
      })
    : Effect.succeed(input.manager);

export const withCodexIntegrationAuthorization =
  withVendorIntegrationAuthorization;
