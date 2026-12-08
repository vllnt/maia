import assert from "node:assert/strict";
import test from "node:test";

import { colorOn, toneText } from "./tone.js";

void test("a status word takes its tone's colour on a terminal and stays plain otherwise", () => {
  assert.equal(toneText("Ready", "ok", true), "\u001B[32mReady\u001B[0m");
  assert.equal(
    toneText("Found, not approved", "needs-you", true),
    "\u001B[33mFound, not approved\u001B[0m",
  );
  assert.equal(toneText("Failed", "broken", true), "\u001B[31mFailed\u001B[0m");
  assert.equal(
    toneText("Not installed", "off", true),
    "\u001B[90mNot installed\u001B[0m",
  );
  assert.equal(toneText("Starting", "busy", true), "Starting");
  assert.equal(toneText("Ready", "ok", false), "Ready");
});

void test("colour is on only for a terminal without JSON or NO_COLOR", () => {
  const terminal = { stdoutIsTerminal: true };
  assert.equal(colorOn(false, {}, terminal), true);
  assert.equal(colorOn(false, { noColor: "" }, terminal), true);
  assert.equal(colorOn(false, { noColor: "1" }, terminal), false);
  assert.equal(colorOn(true, {}, terminal), false);
  assert.equal(colorOn(false, {}, { stdoutIsTerminal: false }), false);
  assert.equal(colorOn(false, {}, {}), false);
});
