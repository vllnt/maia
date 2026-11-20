import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, Layer } from "effect";

import {
  type HeadroomConfig,
  readHeadroomConfig,
} from "../../configuration/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import { type HeadroomOptions, requireHostHeadroom } from "./gate.js";
import { HostCapacity, type HostCapacityFacts } from "./host.js";
import { makeMemoryWatch, type MemoryCrossing } from "./memory-pressure.js";

const idleHost: HostCapacityFacts = {
  diskFreePercent: 100,
  loadPerCpu: 0,
  memoryAvailablePercent: 100,
};

/**
 * The per-command checks over one host reading. They share one memory watch,
 * so whichever check sees a change of memory level records it once. A record
 * that fails logs a warning and never refuses the command.
 */
export const makeHeadroom = Effect.fn("SessionAdmission.headroom")(function* (
  config: HeadroomConfig,
  capacity: Layer.Layer<HostCapacity>,
  record: (crossing: MemoryCrossing) => Effect.Effect<void, NodeRuntimeError>,
) {
  const onMemory = yield* makeMemoryWatch(config, (crossing) =>
    record(crossing).pipe(
      Effect.catch(() => Effect.logWarning("maia.node.memory_event_failed")),
    ),
  );
  const check = (options: HeadroomOptions) =>
    requireHostHeadroom(config, { onMemory, ...options }).pipe(
      Effect.provide(capacity),
    );
  return {
    /** Before a turn queues: memory refuses, and a busy CPU or disk never stops a running Session's next turn. */
    memory: check({ resources: ["memory"] }),
    /** Before a Session starts, resumes or gets created: every resource. */
    session: check({}),
  };
});

/**
 * Reads the headroom settings once and returns the per-command checks. `idle`
 * reports an unloaded host, for a Node that starts no real process.
 */
export const makeSessionHeadroom = Effect.fn(
  "SessionAdmission.sessionHeadroom",
)(function* (
  stateDirectory: string,
  host: "idle" | "live",
  record: (crossing: MemoryCrossing) => Effect.Effect<void, NodeRuntimeError>,
) {
  const capacity =
    host === "live"
      ? HostCapacity.layer(stateDirectory).pipe(
          Layer.provide(NodeFileSystem.layer),
        )
      : Layer.succeed(HostCapacity, { read: Effect.succeed(idleHost) });
  return yield* makeHeadroom(yield* readHeadroomConfig, capacity, record);
});
