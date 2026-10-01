import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import {
  browserErrorClipboardLayer,
  copyDisplayedError,
} from "./error-clipboard.ts";

const manualCopy =
  "Could not copy. Select the error text and copy it manually.";

const withClipboard = async <T>(
  clipboard: unknown,
  run: () => Promise<T>,
): Promise<T> => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: clipboard,
  });
  try {
    return await run();
  } finally {
    Reflect.deleteProperty(navigator, "clipboard");
  }
};

void test("the browser clipboard layer fails closed when the host has no clipboard", async () => {
  assert.equal(Reflect.get(navigator, "clipboard"), undefined);
  assert.equal(
    await Effect.runPromise(
      copyDisplayedError("Node unavailable").pipe(
        Effect.provide(browserErrorClipboardLayer),
      ),
    ),
    manualCopy,
  );
});

void test("the browser clipboard layer writes the displayed error text", async () => {
  const written: string[] = [];
  const result = await withClipboard(
    {
      writeText: (text: string) => {
        written.push(text);
        return Promise.resolve();
      },
    },
    () =>
      Effect.runPromise(
        copyDisplayedError("Node unavailable").pipe(
          Effect.provide(browserErrorClipboardLayer),
        ),
      ),
  );
  assert.equal(result, "Copied");
  assert.deepEqual(written, ["Node unavailable"]);
});

void test("a rejected browser clipboard write asks for a manual copy", async () => {
  const result = await withClipboard(
    { writeText: () => Promise.reject(new Error("permission denied")) },
    () =>
      Effect.runPromise(
        copyDisplayedError("Node unavailable").pipe(
          Effect.provide(browserErrorClipboardLayer),
        ),
      ),
  );
  assert.equal(result, manualCopy);
});
