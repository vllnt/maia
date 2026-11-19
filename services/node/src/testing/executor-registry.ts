import { Effect } from "effect";

import type {
  ExecutorRegistration,
  ExecutorRegistry,
  ExecutorRuntimeService,
} from "../harness/conversation/index.js";
import {
  declareCapabilities,
  type ExecutorCapabilities,
  makeExecutorRegistry,
} from "../harness/registry/index.js";

const RUN_INTERRUPT_QUEUE = { interrupt: true, queue: true, turnStart: true };

/** A test double declares what it does: run, interrupt and queue turns, unless a test names others. */
export const testRegistration = (
  id: string,
  runtime: ExecutorRuntimeService,
  capabilities?: Partial<ExecutorCapabilities>,
): ExecutorRegistration => ({
  capabilities: declareCapabilities(capabilities ?? RUN_INTERRUPT_QUEUE),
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
