import assert from "node:assert/strict";
import test from "node:test";

import { currentOptionSpellings } from "./deprecated.js";

void test("a deprecated option reads as its current spelling, with or without an inline value", () => {
  assert.deepEqual(
    currentOptionSpellings(
      ["session", "create"],
      ["--executor", "codex-cli", "--message=go", "--harness", "x"],
    ),
    ["--harness", "codex-cli", "--text=go", "--harness", "x"],
  );
});

void test("text after the separator and other commands are left as typed", () => {
  assert.deepEqual(
    currentOptionSpellings(
      ["session", "switch"],
      ["--executor", "claude-code", "--", "--executor"],
    ),
    ["--harness", "claude-code", "--", "--executor"],
  );
  assert.deepEqual(
    currentOptionSpellings(["session", "switch"], ["--message", "go"]),
    ["--message", "go"],
  );
  assert.deepEqual(
    currentOptionSpellings(["turn", "send"], ["--executor", "codex-cli"]),
    ["--executor", "codex-cli"],
  );
});
