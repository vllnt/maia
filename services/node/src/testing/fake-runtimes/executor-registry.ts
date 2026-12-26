import { Effect } from "effect";

import type {
  ExecutorRegistration,
  ExecutorRegistry,
  ExecutorRuntimeService,
} from "../../harness/conversation/index.js";
import {
  declareCapabilities,
  type ExecutorCapabilities,
  isVendorExecutor,
  makeExecutorRegistry,
} from "../../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

const RUN_INTERRUPT_QUEUE = { interrupt: true, queue: true, turnStart: true };

/** The steer of a test runtime that has none: the Node interrupts and restarts instead. */
export const steerUnsupported = (): Effect.Effect<never, NodeRuntimeError> =>
  Effect.fail(
    makeNodeRuntimeError(
      "command_not_implemented",
      "A test runtime has no native steer.",
    ),
  );

/**
 * A test double declares what it does: run, interrupt and queue turns, unless
 * a test names others. A vendor double enforces policy and launches with the
 * Project instructions as the real adapter does, so it may offer the vendor's
 * permission modes.
 */
export const testRegistration = (
  id: string,
  runtime: ExecutorRuntimeService,
  capabilities?: Partial<ExecutorCapabilities>,
): ExecutorRegistration => ({
  capabilities: declareCapabilities({
    policyEnforcement: isVendorExecutor(id),
    ...(capabilities ?? RUN_INTERRUPT_QUEUE),
  }),
  carriesProjectInstructions: isVendorExecutor(id),
  id,
  runtime,
});

/** A registry of test runtimes by executor id, for a service under test. */
export const testExecutorRegistry = (
  runtimes: Readonly<Record<string, ExecutorRuntimeService>>,
): ExecutorRegistry =>
  Effect.runSync(
    makeExecutorRegistry(
      Object.entries(runtimes).map(([id, runtime]) =>
        testRegistration(id, runtime),
      ),
    ),
  );

/** A registry in which both vendor ids run one runtime. */
export const vendorExecutorRegistry = (
  runtime: ExecutorRuntimeService,
): ExecutorRegistry =>
  testExecutorRegistry({ ["claude-code"]: runtime, ["codex-cli"]: runtime });
