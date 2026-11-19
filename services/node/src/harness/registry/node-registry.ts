import { SESSION_SPAWN_HARNESSES } from "@maiaos/protocol";

import {
  declareCapabilities,
  type ExecutorRegistration,
  makeExecutorRegistry,
} from "./registry.js";

/**
 * The harnesses `session.spawn` names. Their turns run through `session.spawn`
 * and the Pi runtime, not the Session runtime, so they register without a
 * runtime and `runtime(id)` refuses them by design. They declare what both Pi
 * runtimes share: starting and interrupting a turn.
 */
export const spawnHarnessRegistrations: readonly ExecutorRegistration<never>[] =
  SESSION_SPAWN_HARNESSES.map((id) => ({
    capabilities: declareCapabilities({ interrupt: true, turnStart: true }),
    id,
  }));

/** The Node's registry: the given adapters beside the harnesses `session.spawn` names. */
export const makeNodeExecutorRegistry = <TRuntime>(
  adapters: readonly ExecutorRegistration<TRuntime>[],
) =>
  makeExecutorRegistry<TRuntime>([...adapters, ...spawnHarnessRegistrations]);
