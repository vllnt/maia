import { SESSION_SPAWN_HARNESSES } from "@maiaos/protocol";

import {
  declareCapabilities,
  type ExecutorRegistration,
  makeExecutorRegistry,
} from "./registry.js";

/**
 * The Pi harnesses `SESSION_SPAWN_HARNESSES` names, which an Agent may name.
 * Their turns run through the Pi runtime, not the Session runtime, so they
 * register without a runtime and `runtime(id)` refuses them by design. They
 * declare what both Pi runtimes share: starting and interrupting a turn.
 */
export const spawnHarnessRegistrations: readonly ExecutorRegistration<never>[] =
  SESSION_SPAWN_HARNESSES.map((id) => ({
    capabilities: declareCapabilities({ interrupt: true, turnStart: true }),
    id,
  }));

/**
 * The Node's registry: the given adapters beside the Pi harnesses no adapter
 * runs yet. An adapter for one of them, such as the `maia-agent` or `pi`
 * executor (H5), takes the place of its entry without a runtime.
 */
export const makeNodeExecutorRegistry = <TRuntime>(
  adapters: readonly ExecutorRegistration<TRuntime>[],
) =>
  makeExecutorRegistry<TRuntime>([
    ...adapters,
    ...spawnHarnessRegistrations.filter(
      (spawn) => !adapters.some((adapter) => adapter.id === spawn.id),
    ),
  ]);
