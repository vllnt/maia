import assert from "node:assert/strict";
import test from "node:test";

import {
  decodeTerminalBase64,
  encodeTerminalBase64,
  terminalLineFeedCount,
} from "./terminal-session-codec.ts";

void test("terminal base64 conversion preserves every byte value", () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
  assert.deepEqual(decodeTerminalBase64(encodeTerminalBase64(bytes)), bytes);
});

void test("terminal line retention counts only line-feed bytes", () => {
  const chunks = [new Uint8Array([10, 13, 10]), new Uint8Array([0, 10])];
  assert.equal(terminalLineFeedCount(chunks), 3);
});
