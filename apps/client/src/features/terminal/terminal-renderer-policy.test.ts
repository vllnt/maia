import assert from "node:assert/strict";
import test from "node:test";

import {
  inspectTerminalRendererRetention,
  isTerminalRendererOutputBatchAllowed,
  isTerminalRendererWriteChunkAllowed,
  isTerminalSearchQueryAllowed,
  isTerminalTitleAllowed,
  isTerminalViewportAllowed,
  mountedTerminalRendererCount,
  terminalRendererPolicy,
} from "./terminal-renderer-policy.ts";

void test("terminal renderer resources stay bounded across sixteen terminal tabs", () => {
  assert.deepEqual(terminalRendererPolicy, {
    maximumMountedTerminals: 1,
    maximumPendingOutputBytesPerTerminal: 524_288,
    maximumPendingOutputItemsPerTerminal: 128,
    maximumRetainedInputBytesPerMountedTerminal: 2_097_152,
    maximumScrollbackLinesPerMountedTerminal: 5000,
    maximumSearchMatches: 1000,
    maximumSearchQueryBytes: 512,
    maximumTerminalTabs: 16,
    maximumTitleBytes: 512,
    maximumWriteChunkBytes: 32_768,
    resizeCoalesceWindowMs: 16,
    teardownDeadlineMs: 500,
  });
  assert.equal(
    mountedTerminalRendererCount({ paneCount: 4, terminalTabCount: 16 }),
    1,
  );
  assert.deepEqual(
    [
      { paneCount: 1, terminalTabCount: 1 },
      { paneCount: 4, terminalTabCount: 4 },
      { paneCount: 4, terminalTabCount: 8 },
      { paneCount: 4, terminalTabCount: 16 },
    ].map((input) => mountedTerminalRendererCount(input)),
    [1, 1, 1, 1],
  );
  assert.equal(
    mountedTerminalRendererCount({ paneCount: -1, terminalTabCount: 16 }),
    0,
  );
});

void test("renderer retention crosses a typed recreate boundary", () => {
  assert.equal(
    inspectTerminalRendererRetention({
      retainedInputBytes: 2_097_152,
      retainedLines: 5000,
    }),
    "accept",
  );
  assert.equal(
    inspectTerminalRendererRetention({
      retainedInputBytes: 2_097_153,
      retainedLines: 5000,
    }),
    "recreate-from-bounded-snapshot",
  );
  assert.equal(
    inspectTerminalRendererRetention({
      retainedInputBytes: 1,
      retainedLines: 5001,
    }),
    "recreate-from-bounded-snapshot",
  );
  assert.equal(
    inspectTerminalRendererRetention({
      retainedInputBytes: -1,
      retainedLines: 1,
    }),
    "reject-invalid",
  );
});

void test("renderer write, queue, and search admission rejects hostile bounds", () => {
  assert.equal(
    isTerminalRendererWriteChunkAllowed(new Uint8Array(32_768)),
    true,
  );
  assert.equal(
    isTerminalRendererWriteChunkAllowed(new Uint8Array(32_769)),
    false,
  );
  assert.equal(
    isTerminalRendererOutputBatchAllowed({ bytes: 524_288, items: 128 }),
    true,
  );
  assert.equal(
    isTerminalRendererOutputBatchAllowed({ bytes: 524_289, items: 128 }),
    false,
  );
  assert.equal(isTerminalSearchQueryAllowed("x".repeat(512)), true);
  assert.equal(isTerminalSearchQueryAllowed("é".repeat(512)), false);
  assert.equal(isTerminalSearchQueryAllowed(""), false);
  assert.equal(isTerminalViewportAllowed({ columns: 500, rows: 300 }), true);
  assert.equal(isTerminalViewportAllowed({ columns: 501, rows: 300 }), false);
  assert.equal(isTerminalViewportAllowed({ columns: 80, rows: 1 }), false);
  assert.equal(isTerminalTitleAllowed("x".repeat(512)), true);
  assert.equal(isTerminalTitleAllowed("é".repeat(512)), false);
});
