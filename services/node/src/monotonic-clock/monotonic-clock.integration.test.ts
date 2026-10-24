import { uptime } from "node:os";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { describe, expect } from "vitest";

import { MonotonicClock } from "./monotonic-clock.js";

// /proc belongs to Linux, and CI runs this file on linux-x64.
const describeLinux = process.platform === "linux" ? describe : describe.skip;

describeLinux("MonotonicClock on this Linux host", () => {
  it.live("parses the real /proc files and keeps counting", () =>
    Effect.gen(function* () {
      const clock = yield* MonotonicClock;
      const first = yield* clock.read;
      const second = yield* clock.read;
      expect(first.epoch).toBe(0);
      expect(second.epoch).toBe(0);
      expect(second.milliseconds).toBeGreaterThanOrEqual(first.milliseconds);
      // Node reads the same boot-time clock; /proc/uptime rounds to a hundredth.
      expect(Math.abs(second.milliseconds - uptime() * 1000)).toBeLessThan(
        2000,
      );
    }).pipe(
      Effect.provide(
        MonotonicClock.layer.pipe(Layer.provide(NodeFileSystem.layer)),
      ),
    ),
  );
});
