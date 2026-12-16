import assert from "node:assert/strict";
import { test } from "node:test";

import { isFenceRefusal, refusesUnauthenticated } from "./self-host.mjs";

void test("the fence of a restored approval counts as its refusal, in the text before and after it named the re-approval steps", () => {
  [
    "Codex's approval on this node is fenced after a cleanup Maia could not prove. End any leftover Codex or maia-process-host process, then run 'maia integration remove codex'. Then approve it again.",
    "Codex's approval on this node is fenced: Maia could not prove that a process it started under that approval has ended, after a crash or a restore from another Node's snapshot. To approve it on this host again, run 'maia integration remove codex', then 'maia integration plan codex' and 'apply'.",
  ].forEach((message) => {
    assert.equal(isFenceRefusal(message), true, message);
  });
});

void test("any other refusal is not the fence: an unknown command, a corrupt store, a timeout or a fence that names no step", () => {
  [
    "maia session history read exited 64: unknown command 'history'",
    "maia session history read exited 70: The persisted session event is invalid.",
    "the maia CLI did not answer within 120 s",
    "Codex's approval on this node is fenced.",
    "",
  ].forEach((message) => {
    assert.equal(isFenceRefusal(message), false, message);
  });
});

void test("the reach listener refuses a request without a valid bearer only with 401 or 403", () => {
  assert.deepEqual([200, 202, 401, 403, 404, 500].map(refusesUnauthenticated), [
    false,
    false,
    true,
    true,
    false,
    false,
  ]);
});
