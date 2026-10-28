import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { CliArgumentError } from "./arguments.js";
import type { BoundedStdinRequest } from "./stdin.js";
import { readBoundedStdin as readBoundedStream, replayStdin } from "./stdin.js";

/** Reads an async iterable the way the process reads its stdin stream. */
const readBoundedStdin = (
  input: AsyncIterable<Uint8Array>,
  request: BoundedStdinRequest,
): Promise<string> =>
  Effect.runPromise(
    readBoundedStream(
      Stream.fromAsyncIterable(input, (error) => error),
      request,
    ),
  );

/** An input that records whether a reader closed it before its end. */
const trackedInput = (chunks: readonly Uint8Array[]) => {
  let index = 0;
  let ended = false;
  let returned = false;
  const iterator: AsyncIterator<Uint8Array> = {
    next: () => {
      const value = chunks[index];
      if (value === undefined) {
        ended = true;
        return Promise.resolve({ done: true, value: undefined });
      }
      index += 1;
      return Promise.resolve({ done: false, value });
    },
    return: () => {
      returned ||= !ended;
      return Promise.resolve({ done: true, value: undefined });
    },
  };
  return {
    input: { [Symbol.asyncIterator]: () => iterator },
    returned: () => returned,
  };
};

void test("collects bounded chunks without quadratic array cloning", async () => {
  const tracked = trackedInput([
    new TextEncoder().encode("one"),
    new TextEncoder().encode("two"),
  ]);
  assert.equal(
    await readBoundedStdin(tracked.input, {
      label: "test",
      maxBytes: 6,
      maxChunks: 2,
    }),
    "onetwo",
  );
  assert.equal(tracked.returned(), false);
});

void test("advances stdin only as each bounded iterator step is needed", async () => {
  const eof = Promise.withResolvers<IteratorResult<Uint8Array>>();
  const secondStepRequested = Promise.withResolvers<true>();
  let nextCalls = 0;
  const iterator: AsyncIterator<Uint8Array> = {
    next: () => {
      nextCalls += 1;
      if (nextCalls === 1) {
        return Promise.resolve({
          done: false,
          value: new TextEncoder().encode("one"),
        });
      }
      if (nextCalls === 2) secondStepRequested.resolve(true);
      return eof.promise;
    },
  };
  const reading = readBoundedStdin(
    { [Symbol.asyncIterator]: () => iterator },
    { label: "on-demand test", maxBytes: 1024, maxChunks: 1024 },
  );

  await secondStepRequested.promise;
  assert.equal(nextCalls, 2);
  eof.resolve({ done: true, value: undefined });
  assert.equal(await reading, "one");
});

void test("closes the iterator on byte and chunk overflow", async () => {
  const byteOverflow = trackedInput([new TextEncoder().encode("12345")]);
  await assert.rejects(
    readBoundedStdin(byteOverflow.input, {
      label: "byte test",
      maxBytes: 4,
      maxChunks: 2,
    }),
    CliArgumentError,
  );
  assert.equal(byteOverflow.returned(), true);

  const chunkOverflow = trackedInput([
    new TextEncoder().encode("1"),
    new TextEncoder().encode("2"),
  ]);
  await assert.rejects(
    readBoundedStdin(chunkOverflow.input, {
      label: "chunk test",
      maxBytes: 2,
      maxChunks: 1,
    }),
    CliArgumentError,
  );
  assert.equal(chunkOverflow.returned(), true);
});

void test("rejects invalid UTF-8 after bounded collection", async () => {
  const tracked = trackedInput([Uint8Array.from([195, 40])]);
  await assert.rejects(
    readBoundedStdin(tracked.input, {
      label: "UTF-8 test",
      maxBytes: 2,
      maxChunks: 1,
    }),
    /valid UTF-8/u,
  );
});

void test("a replayed input serves each later read within that read's own bound", async () => {
  const replay = replayStdin("x".repeat(9000));
  const preview = { label: "preview", maxBytes: 65_536, maxChunks: 256 };
  const served = await Effect.runPromise(replay(preview));
  assert.equal(served.length, 9000);
  const input = { label: "routine input", maxBytes: 8192, maxChunks: 32 };
  const refused = await Effect.runPromise(Effect.flip(replay(input)));
  assert.ok(refused instanceof CliArgumentError);
  assert.equal(
    refused.message,
    "Standard input exceeds the bounded routine input limit.",
  );
});
