import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { readPids } from "./fixture-wait.js";

// Each read returns what the pid file holds at that moment: empty, half
// written, whole. A step of 1 ms stays under the reader's 25 ms poll, so one
// step never lets it poll twice. The test steps until the next read begins, which
// shows the reader judged the last content incomplete and polled again.
it.effect("readPids waits through an empty or half-written pid file", () =>
  Effect.gen(function* () {
    const contents = ["", "42", "4242\n"];
    let reads = 0;
    const reader = yield* Effect.forkChild(
      readPids("pids", () => Promise.resolve(contents[reads++] ?? "")),
    );
    const untilRead = (count: number) =>
      TestClock.adjust("1 millis").pipe(
        Effect.repeat({
          until: () => reads >= count || reader.pollUnsafe() !== undefined,
        }),
      );

    yield* untilRead(2);
    expect(reader.pollUnsafe()).toBeUndefined();
    yield* untilRead(3);
    expect(yield* Fiber.join(reader)).toEqual([4242]);
  }),
);
