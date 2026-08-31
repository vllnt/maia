import assert from "node:assert/strict";
import test from "node:test";

import { createTerminalOutputQueue } from "./terminal-output-queue.ts";
import { terminalRendererPolicy } from "./terminal-renderer-policy.ts";

void test("xterm backlog accepts a complete batch or rejects it without a partial enqueue", () => {
  const writes: Uint8Array[] = [];
  const callbacks: (() => void)[] = [];
  const queue = createTerminalOutputQueue({
    write: (chunk, onWritten) => {
      writes.push(chunk);
      callbacks.push(onWritten);
    },
  });
  const first = Array.from(
    { length: terminalRendererPolicy.maximumPendingOutputItemsPerTerminal },
    () => new Uint8Array([1]),
  );

  assert.equal(queue.enqueue(first), true);
  assert.equal(writes.length, 1);
  assert.equal(queue.enqueue([new Uint8Array([2])]), false);
  callbacks.shift()?.();
  assert.equal(writes.length, 2);
});

void test("disposing an xterm backlog rejects future batches and stale write callbacks are inert", () => {
  const callbacks: (() => void)[] = [];
  let writes = 0;
  const queue = createTerminalOutputQueue({
    write: (_chunk, onWritten) => {
      writes += 1;
      callbacks.push(onWritten);
    },
  });

  assert.equal(queue.enqueue([new Uint8Array([1]), new Uint8Array([2])]), true);
  queue.dispose();
  callbacks.shift()?.();
  assert.equal(writes, 1);
  assert.equal(queue.enqueue([new Uint8Array([3])]), false);
});
