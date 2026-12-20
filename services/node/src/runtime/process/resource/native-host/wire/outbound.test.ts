import { it as effectIt } from "@effect/vitest";
import { Effect, Ref } from "effect";
import { describe, expect } from "vitest";

import {
  makeStartedProcessConnection,
  narrowInputLimits,
  patterned,
  processRequest,
  sentInput,
} from "../testing/process-connection.js";

describe("native process-host standard input", () => {
  effectIt.effect(
    "frames a write to fit a pending-input budget smaller than a data frame",
    () =>
      Effect.scoped(
        Effect.forEach(
          [
            [1, [1]],
            [8192, [8192]],
            [8193, [8192, 1]],
            [16_385, [8192, 8192, 1]],
          ] as const,
          ([length, frameLengths]) =>
            Effect.gen(function* () {
              const { input, writes } =
                yield* makeStartedProcessConnection(narrowInputLimits);
              const bytes = patterned(length);

              yield* input.write(bytes);

              const frames = sentInput(yield* Ref.get(writes));
              expect(frames.map((frame) => frame.byteLength)).toEqual(
                frameLengths,
              );
              expect(Buffer.concat(frames).equals(bytes)).toBe(true);
            }),
          { discard: true },
        ),
      ),
  );

  effectIt.effect(
    "takes a write of any length and sends it in frames the host accepts, one write's frames together",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { input, writes } = yield* makeStartedProcessConnection();
          const first = Buffer.alloc(40 * 1024, 0x61);
          const second = Buffer.alloc(40 * 1024, 0x62);

          yield* Effect.all([input.write(first), input.write(second)], {
            concurrency: "unbounded",
          });

          const frames = sentInput(yield* Ref.get(writes));
          expect(
            frames.every(
              (frame) =>
                frame.byteLength <=
                processRequest.streamLimits.maximumDataChunkBytes,
            ),
          ).toBe(true);
          const sent = Buffer.concat(frames).toString("latin1");
          expect([
            `${"a".repeat(40 * 1024)}${"b".repeat(40 * 1024)}`,
            `${"b".repeat(40 * 1024)}${"a".repeat(40 * 1024)}`,
          ]).toContain(sent);
        }),
      ),
  );

  effectIt.effect(
    "takes an empty write without a frame and still delivers the next write",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { input, writes } = yield* makeStartedProcessConnection();

          yield* input.write(new Uint8Array(0));
          expect(sentInput(yield* Ref.get(writes))).toEqual([]);

          yield* input.write(Buffer.from("after-empty\n"));
          expect(
            sentInput(yield* Ref.get(writes)).map((frame) =>
              frame.toString("utf8"),
            ),
          ).toEqual(["after-empty\n"]);
        }),
      ),
  );
});
