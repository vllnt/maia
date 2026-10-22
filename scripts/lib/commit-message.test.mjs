import assert from "node:assert/strict";
import test from "node:test";

import { trailerValues } from "./commit-message.mjs";

const log = [
  [
    "feat: squashed (#1)",
    "",
    "* feat(cli): first",
    "",
    "Growth-Accepted: a new slice",
    "metrics-accepted : folded",
    "  across two lines",
    "",
    "* docs: later",
    "",
    "A body that wraps where the next line starts with",
    "Growth-Accepted: and reads as prose.",
    "",
    "  Growth-Accepted: indented",
    "",
    "Growth-Accepted:",
    "",
    "Metrics-Accepted:",
    "\ton the next line",
  ].join("\n"),
  "fix: GitHub writes no final newline\n\nGROWTH-ACCEPTED : last paragraph",
  "feat(cli): an earlier commit\n",
  "fix(cli): written on Windows\r\n\r\nGrowth-Accepted: crlf reason\r\n",
].join("\0");

void test("reads a key's trailers in every trailer paragraph of the log", () => {
  assert.deepEqual(trailerValues(log, "Growth-Accepted"), [
    "a new slice",
    "last paragraph",
    "crlf reason",
  ]);
  assert.deepEqual(trailerValues(log, "Metrics-Accepted"), [
    "folded across two lines",
    "on the next line",
  ]);
});
