import assert from "node:assert/strict";
import test from "node:test";

import { noticeText } from "./notice.ts";

void test("composer notices say what happened in a few words", () => {
  assert.equal(noticeText(), undefined);
  assert.equal(noticeText({ kind: "settled" }), "Reply received.");
  assert.equal(noticeText({ action: "send", kind: "accepted" }), "Sent.");
  assert.equal(
    noticeText({ action: "send", kind: "failed", reason: "declined" }),
    "Not sent.",
  );
  assert.match(
    noticeText({ action: "send", kind: "failed", reason: "outcome_unknown" }) ??
      "",
    /retry safely/u,
  );
  assert.equal(
    noticeText({
      action: "interrupt",
      code: "storage_conflict",
      kind: "failed",
      reason: "refused",
    }),
    "Couldn’t interrupt (storage_conflict).",
  );
});
