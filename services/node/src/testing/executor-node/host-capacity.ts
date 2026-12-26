import { Effect, Layer } from "effect";

import { HostCapacity } from "../../session/admission/index.js";

/** An unloaded host, for a test Node that starts no real process. */
export const idleHostCapacity = Layer.succeed(HostCapacity, {
  read: Effect.succeed({
    diskFreePercent: 100,
    loadPerCpu: 0,
    memoryAvailablePercent: 100,
  }),
});
