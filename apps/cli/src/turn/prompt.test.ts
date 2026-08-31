import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import { CliArgumentError } from "../command-line/arguments.js";

import { readTurnPrompt } from "./prompt.js";

void test("reads split UTF-8 turn input within the byte bound", async () => {
  const encoded = Buffer.from("Review 🧠", "utf8");
  const prompt = await readTurnPrompt(
    Readable.from([
      encoded.subarray(0, 8),
      encoded.subarray(8, 10),
      encoded.subarray(10),
    ]),
  );
  assert.equal(prompt, "Review 🧠");
});

void test("rejects oversized and invalid UTF-8 turn input", async () => {
  await assert.rejects(
    readTurnPrompt(Readable.from([Buffer.alloc(16 * 1024 + 1, 97)])),
    CliArgumentError,
  );
  await assert.rejects(
    readTurnPrompt(Readable.from([Buffer.from([195, 40])])),
    CliArgumentError,
  );
});

void test("bounds chunk fan-in and closes rejected input", async () => {
  let closed = false;
  let emitted = 0;
  const input: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]: () => ({
      next: () =>
        Promise.resolve(
          emitted++ <= 1024
            ? { done: false as const, value: Buffer.alloc(0) }
            : { done: true as const, value: Buffer.alloc(0) },
        ),
      return: () => {
        closed = true;
        return Promise.resolve({ done: true as const, value: Buffer.alloc(0) });
      },
    }),
  };

  await assert.rejects(readTurnPrompt(input), CliArgumentError);
  assert.equal(closed, true);
});
