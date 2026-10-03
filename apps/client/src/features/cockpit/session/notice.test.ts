import assert from "node:assert/strict";
import test from "node:test";

import { noticeText } from "./notice.ts";

void test("composer notices say what happened in a few words", () => {
  assert.equal(noticeText(), undefined);
  assert.equal(noticeText({ kind: "settled" }), "Reply received.");
  assert.equal(noticeText({ kind: "still-running" }), "Still working.");
  assert.equal(noticeText({ action: "send", kind: "accepted" }), "Sent.");
  assert.equal(
    noticeText({ action: "interrupt", kind: "accepted" }),
    "Interrupted.",
  );
  assert.equal(
    noticeText({ action: "approve", kind: "accepted" }),
    "Approved.",
  );
  assert.equal(
    noticeText({ action: "send", kind: "failed", reason: "declined" }),
    "Not sent.",
  );
  assert.equal(
    noticeText({
      action: "approve",
      code: "request_denied",
      kind: "failed",
      reason: "denied",
    }),
    "Not sent. Try again.",
  );
  assert.equal(noticeText({ action: "deny", kind: "accepted" }), "Denied.");
  assert.deepEqual(
    (
      [
        "answered",
        "approved",
        "cancelled",
        "denied",
        "expired",
        "pending",
      ] as const
    ).map((status) => noticeText({ kind: "approval-settled", status })),
    [
      "Already answered.",
      "Already approved.",
      "Already cancelled.",
      "Already denied.",
      "This request expired.",
      "Still waiting for an answer.",
    ],
  );
  assert.equal(
    noticeText({ action: "send", kind: "failed", reason: "outcome_unknown" }),
    "Not sure it went through. Send again to retry safely.",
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
