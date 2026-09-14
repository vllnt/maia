import { it as effectIt } from "@effect/vitest";
import { Effect, Fiber, Ref, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  type BootstrapConfirmationBinding,
  BootstrapConfirmationReader,
  type BootstrapConfirmationStream,
} from "./bootstrap-confirmation-reader.js";

const binding: BootstrapConfirmationBinding = {
  commandId: "command_bootstrap_01",
  inputDigest: `sha256:${"a".repeat(64)}`,
  nodeEpoch: "epoch_01",
  previewId: "preview_01",
};
const frame = {
  ...binding,
  kind: "team-workspace.bootstrap.confirmation",
  schemaVersion: 1,
} as const;
const encode = (value: unknown): Uint8Array =>
  new TextEncoder().encode(JSON.stringify(value));

const makeStream = Effect.fnUntraced(function* (chunks: readonly Uint8Array[]) {
  const closes = yield* Ref.make(0);
  const stream: BootstrapConfirmationStream = {
    close: Ref.update(closes, (count) => count + 1),
    read: Stream.fromIterable(chunks),
  };
  return { closes, stream };
});
const readWith = (stream: BootstrapConfirmationStream, expected = binding) =>
  Effect.gen(function* () {
    const reader = yield* BootstrapConfirmationReader;
    return yield* reader.read(expected);
  }).pipe(Effect.provide(BootstrapConfirmationReader.layer(stream)));

const readError = (stream: BootstrapConfirmationStream, expected = binding) =>
  readWith(stream, expected).pipe(Effect.flip);

describe("bootstrap confirmation reader", () => {
  effectIt.effect(
    "reads one fragmented strict UTF-8 JSON frame through EOF",
    () =>
      Effect.gen(function* () {
        const bytes = encode(frame);
        const fixture = yield* makeStream([
          bytes.subarray(0, 17),
          bytes.subarray(17),
        ]);
        expect(yield* readWith(fixture.stream)).toEqual(frame);
        expect(yield* Ref.get(fixture.closes)).toBe(1);
      }),
  );

  effectIt.effect(
    "rejects malformed, appended, oversized, and mismatched frames",
    () =>
      Effect.forEach(
        [
          new Uint8Array([123, 34, 120, 34, 58, 255, 125]),
          encode({ ...frame, extra: true }),
          new Uint8Array(4097),
          encode({ ...frame, previewId: "preview_other" }),
        ],
        (bytes, index) =>
          Effect.gen(function* () {
            const fixture = yield* makeStream([bytes]);
            const error = yield* readError(fixture.stream);
            expect(error.code).toBe(
              index === 3
                ? "bootstrap_binding_mismatch"
                : "bootstrap_channel_invalid",
            );
          }),
      ),
  );

  effectIt.effect("consumes once and closes once", () =>
    Effect.gen(function* () {
      const fixture = yield* makeStream([encode(frame)]);
      yield* Effect.gen(function* () {
        const reader = yield* BootstrapConfirmationReader;
        expect(yield* reader.read(binding)).toEqual(frame);
        expect(yield* Ref.get(fixture.closes)).toBe(0);
        expect(yield* reader.read(binding).pipe(Effect.flip)).toMatchObject({
          code: "bootstrap_channel_invalid",
        });
      }).pipe(
        Effect.provide(BootstrapConfirmationReader.layer(fixture.stream)),
      );
      expect(yield* Ref.get(fixture.closes)).toBe(1);
    }),
  );

  effectIt.effect("times out, interrupts the stream, and closes", () =>
    Effect.gen(function* () {
      const closes = yield* Ref.make(0);
      const stream: BootstrapConfirmationStream = {
        close: Ref.update(closes, (count) => count + 1),
        read: Stream.never,
      };
      const fiber = yield* readError(stream).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust("5 minutes");
      expect(yield* Fiber.join(fiber)).toMatchObject({
        code: "bootstrap_preview_expired",
      });
      expect(yield* Ref.get(closes)).toBe(1);
    }),
  );
});
