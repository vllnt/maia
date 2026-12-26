import { Effect, type Scope } from "effect";

import { NEUTRAL_HOSTNAME } from "../../../../scripts/harness-fixture-scan.mjs";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  makeSessionRuntimeAdmission,
  type SessionRuntimeAdmission,
} from "../../../session/runtime/index.js";
import { fakeExecutorRuntimes } from "../../../testing/executors/index.js";
import type {
  ExecutorRegistration,
  ExecutorRegistry,
} from "../../conversation/index.js";
import { makeExecutorRegistry } from "../../registry/index.js";

import { makeRig, type Rig } from "./rig.js";
import type { Scenario } from "./scenarios.js";
import { perform } from "./steps.js";
import type { TraceEvent } from "./tape/index.js";
import { FIXTURE_FORMAT, type Run, type World } from "./world.js";
export { FIXTURE_FORMAT, REPLAY_CONNECTION, type World } from "./world.js";

/** The capabilities an executor declares, sorted and comma separated. */
const declaredNames = (registry: ExecutorRegistry, executorId: string) =>
  Object.entries(
    registry.registrations.find(({ id }) => id === executorId)?.capabilities ??
      {},
  )
    .filter(([, declared]) => declared)
    .map(([name]) => name)
    .toSorted()
    .join(",");

/** Fails naming the executor and the capability a scenario needs and the executor does not declare. */
const requireCapabilities = (
  registry: ExecutorRegistry,
  executorId: string,
  scenario: Scenario,
) => {
  const declared = registry.registrations.find(
    ({ id }) => id === executorId,
  )?.capabilities;
  const lacking = (["turnStart", ...scenario.needs] as const).find(
    (need) => declared?.[need] !== true,
  );
  return lacking === undefined
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `The ${executorId} executor cannot run the ${scenario.name} scenario: it declares no ${lacking}.`,
        ),
      );
};

/** The stand-in executors store no launch credential, so they never ask for one. */
const noCredential = () =>
  Effect.die("A replay's stand-in executor mints no Session credential.");

/**
 * The test Node's executor registry, with the rig's streams and approvals
 * behind the test executor. `replace` puts a real adapter's registration in
 * place of the stand-in the test Node registers under the same id.
 */
export const makeRegistry = (
  rig: Rig,
  replace: (
    admission: SessionRuntimeAdmission,
  ) => Effect.Effect<
    readonly ExecutorRegistration[],
    NodeRuntimeError,
    Scope.Scope
  > = () => Effect.succeed([]),
) =>
  Effect.gen(function* () {
    const admission = yield* makeSessionRuntimeAdmission();
    const replaced = yield* replace(admission);
    const registrations = yield* fakeExecutorRuntimes(undefined, rig.streams)(
      admission,
      { approvals: rig.approvals, sessionCredential: noCredential },
    );
    return yield* makeExecutorRegistry([
      ...registrations.filter(
        ({ id }) => !replaced.some((each) => each.id === id),
      ),
      ...replaced,
    ]);
  });

/** Every executor id the test Node registers. */
export const registeredExecutors = Effect.scoped(
  makeRegistry(makeRig()).pipe(
    Effect.map(({ registrations }) => registrations.map(({ id }) => id)),
  ),
);

/** The world of the test executor: names of folders, no process, no pacing. */
const TEST_WORLD: World = {
  access: "read",
  beforeStep: () => Effect.void,
  folders: {
    nodePrivateRoot: "/private/maia",
    runtimeDirectory: "/private/run/maia/0000000000000000",
    workingDirectory: "/repositories/replay",
  },
  header: {},
  registry: (rig) => makeRegistry(rig),
  settle: () => Effect.void,
  steered: () => Effect.void,
};

/** A run of one scenario on one executor: the registry, its runtime and a rig that holds the header. */
const startRun = (executorId: string, scenario: Scenario, world: World) =>
  Effect.gen(function* () {
    const rig = makeRig();
    const registry = yield* world.registry(rig);
    const runtime = yield* registry.runtime(executorId);
    yield* requireCapabilities(registry, executorId, scenario);
    rig.trace.add({
      ...world.header,
      declares: declaredNames(registry, executorId),
      executor: executorId,
      format: FIXTURE_FORMAT,
      host: NEUTRAL_HOSTNAME,
      scenario: scenario.name,
    });
    const run: Run = {
      acted: 0,
      executorId,
      joined: new Map(),
      registry,
      rig,
      runtime,
      sessions: new Map(),
      turnSessions: new Map(),
      world,
    };
    return run;
  });

/**
 * Runs one scenario through the test Node's executor registry and answers the
 * lines of its fixture before redaction: a header, then each step the driver
 * took and each thing the adapter reported, in order. The scheduler, the
 * registry and the executor's adapter are the code under test.
 */
export const runScenario = Effect.fn("HarnessReplay.runScenario")(function* (
  executorId: string,
  scenario: Scenario,
  world: World = TEST_WORLD,
): Effect.fn.Return<readonly TraceEvent[], NodeRuntimeError, Scope.Scope> {
  const run = yield* startRun(executorId, scenario, world);
  yield* Effect.forEach(scenario.steps, (step) => perform(run, step), {
    discard: true,
  });
  yield* world.settle(run.rig.trace);
  return run.rig.trace.events;
});
