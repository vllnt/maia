import { PassThrough } from "node:stream";

import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, vi } from "vitest";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { bootstrapConfirmation } from "../testing/bootstrap-database.js";

import { readConfirmationRecord } from "./confirmation.js";

const canonical = JSON.stringify(bootstrapConfirmation);

const REJECTED_RECORDS = [
  { body: `${canonical}${canonical}`, label: "an extra frame" },
  { body: `${canonical}\n`, label: "a trailing newline" },
  { body: ` ${canonical}`, label: "leading whitespace" },
  { body: `\uFEFF${canonical}`, label: "a byte order mark" },
  {
    body: JSON.stringify(
      Object.fromEntries([
        ["previewId", bootstrapConfirmation.previewId],
        ["nodeEpoch", bootstrapConfirmation.nodeEpoch],
        ["inputDigest", bootstrapConfirmation.inputDigest],
        ["commandId", bootstrapConfirmation.commandId],
      ]),
    ),
    label: "another key order",
  },
  {
    body: canonical.replace('{"commandId"', '{"commandId":"x","commandId"'),
    label: "a duplicate key",
  },
  {
    body: JSON.stringify({ ...bootstrapConfirmation, extra: "field" }),
    label: "an unknown field",
  },
  {
    body: JSON.stringify({ commandId: "command_1", inputDigest: "sha256:0" }),
    label: "a missing field",
  },
  {
    body: JSON.stringify({
      ...bootstrapConfirmation,
      inputDigest: "sha256:abc",
    }),
    label: "a malformed digest",
  },
  {
    body: JSON.stringify({ ...bootstrapConfirmation, previewId: 7 }),
    label: "a non-string identifier",
  },
  { body: "[]", label: "an array" },
  { body: "YES preview_1", label: "a non-JSON body" },
];

const channelWith = (...chunks: readonly (Buffer | string)[]): PassThrough => {
  const channel = new PassThrough();
  chunks.forEach((chunk) => channel.write(chunk));
  channel.end();
  return channel;
};

const failureOf = (channel: PassThrough) =>
  Effect.flip(readConfirmationRecord(() => channel));

const expectDisposed = (channel: PassThrough) => {
  expect(channel.destroyed).toBe(true);
  expect(channel.closed).toBe(true);
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("confirmation record", () => {
  it.live("reads one canonical record and disposes the channel", () =>
    Effect.gen(function* () {
      const channel = channelWith(canonical);

      const record = yield* readConfirmationRecord(() => channel);

      expect(record).toEqual(bootstrapConfirmation);
      expectDisposed(channel);
    }),
  );

  it.live("assembles a record split across chunks", () =>
    Effect.gen(function* () {
      const channel = channelWith(
        canonical.slice(0, 20),
        canonical.slice(20, 60),
        canonical.slice(60),
      );

      expect(yield* readConfirmationRecord(() => channel)).toEqual(
        bootstrapConfirmation,
      );
    }),
  );

  it.live("clears its frame buffer once the read ends", () =>
    Effect.gen(function* () {
      const allocations: Buffer[] = [];
      const original = Buffer.alloc.bind(Buffer);
      vi.spyOn(Buffer, "alloc").mockImplementation((size, ...rest) => {
        const buffer = original(size, ...rest);
        allocations.push(buffer);
        return buffer;
      });

      yield* readConfirmationRecord(() => channelWith(canonical));

      const frame = allocations.find((buffer) => buffer.byteLength === 4096);
      expect(frame).toBeDefined();
      expect(frame?.every((byte) => byte === 0)).toBe(true);
    }),
  );

  it.live("fails closed on EOF without a record", () =>
    Effect.gen(function* () {
      const channel = channelWith();

      const error: NodeRuntimeError = yield* failureOf(channel);

      expect(error.code).toBe("bootstrap_channel_invalid");
      expectDisposed(channel);
    }),
  );

  REJECTED_RECORDS.forEach(({ body, label }) => {
    it.live(`rejects ${label}`, () =>
      Effect.gen(function* () {
        const channel = channelWith(body);

        const error: NodeRuntimeError = yield* failureOf(channel);

        expect(error.code).toBe("bootstrap_channel_invalid");
        expectDisposed(channel);
      }),
    );
  });

  it.live("rejects invalid UTF-8", () =>
    Effect.gen(function* () {
      const bytes = Buffer.concat([
        Buffer.from(canonical.slice(0, -2)),
        Buffer.from([195, 40]),
        Buffer.from('"}'),
      ]);
      const channel = channelWith(bytes);

      const error: NodeRuntimeError = yield* failureOf(channel);

      expect(error.code).toBe("bootstrap_channel_invalid");
      expectDisposed(channel);
    }),
  );

  it.live("rejects a record over four KiB before the stream ends", () =>
    Effect.gen(function* () {
      const channel = new PassThrough();
      channel.write(Buffer.alloc(4097, 0x61));

      const error: NodeRuntimeError = yield* failureOf(channel);

      expect(error.code).toBe("bootstrap_channel_invalid");
      expectDisposed(channel);
    }),
  );

  it.live("rejects a channel that errors", () =>
    Effect.gen(function* () {
      const channel = new PassThrough();
      channel.destroy(new Error("launcher pipe failed"));

      const error: NodeRuntimeError = yield* failureOf(channel);

      expect(error.code).toBe("bootstrap_channel_invalid");
      expectDisposed(channel);
    }),
  );

  it.live(
    "fails closed when the launcher side closes the channel abruptly",
    () =>
      Effect.gen(function* () {
        const channel = new PassThrough();
        channel.write(canonical.slice(0, 30));
        channel.destroy();

        const error: NodeRuntimeError = yield* failureOf(channel);

        expect(error.code).toBe("bootstrap_channel_invalid");
        expectDisposed(channel);
      }),
  );

  it.live("rejects a channel that cannot be opened", () =>
    Effect.gen(function* () {
      const error: NodeRuntimeError = yield* Effect.flip(
        readConfirmationRecord(() => {
          throw new Error("fd 3 is not open");
        }),
      );

      expect(error.code).toBe("bootstrap_channel_invalid");
    }),
  );

  it.effect("expires after five minutes without a record", () =>
    Effect.gen(function* () {
      const channel = new PassThrough();
      const reader = yield* Effect.forkChild(failureOf(channel));
      yield* Effect.yieldNow;

      yield* TestClock.adjust("299 seconds");
      expect(channel.destroyed).toBe(false);
      yield* TestClock.adjust("1 second");
      const error: NodeRuntimeError = yield* Fiber.join(reader);

      expect(error.code).toBe("bootstrap_preview_expired");
      expectDisposed(channel);
    }),
  );
});
