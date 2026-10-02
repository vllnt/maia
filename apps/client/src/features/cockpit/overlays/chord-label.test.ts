import assert from "node:assert/strict";
import test from "node:test";

import { chordLabel } from "./chord-label.ts";

void test("shortcuts read as the platform writes them", () => {
  assert.equal(chordLabel("mod+k", true), "⌘K");
  assert.equal(chordLabel("mod+k", false), "Ctrl+K");
  assert.equal(chordLabel("mod+shift+enter", false), "Ctrl+Shift+Enter");
  assert.equal(chordLabel("arrowdown", true), "↓");
  assert.equal(chordLabel("?", true), "?");
});
