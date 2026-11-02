import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, Layer } from "effect";

import { readHeadroomConfig } from "../../configuration/index.js";

import { requireHostHeadroom } from "./gate.js";
import { HostCapacity, type HostCapacityFacts } from "./host.js";

const idleHost: HostCapacityFacts = {
  diskFreePercent: 100,
  loadPerCpu: 0,
  memoryAvailablePercent: 100,
};

/**
 * Reads the headroom settings once and returns the per-launch check. `idle`
 * reports an unloaded host, for a Node that starts no real process.
 */
export const makeSessionHeadroom = Effect.fn("SessionAdmission.headroom")(
  function* (stateDirectory: string, host: "idle" | "live") {
    const config = yield* readHeadroomConfig;
    const capacity =
      host === "live"
        ? HostCapacity.layer(stateDirectory)
        : Layer.succeed(HostCapacity, { read: Effect.succeed(idleHost) });
    return requireHostHeadroom(config).pipe(
      Effect.provide(capacity),
      Effect.provide(NodeFileSystem.layer),
    );
  },
);
