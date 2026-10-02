import assert from "node:assert/strict";
import test from "node:test";

import { noticeText } from "./notice.ts";

void test("composer notices say what happened and what to do next", () => {
  assert.equal(noticeText(), undefined);
  assert.equal(noticeText({ kind: "settled" }), "A turn settled.");
  assert.equal(
    noticeText({ action: "send", kind: "accepted" }),
    "Sent. The Node queued the turn.",
  );
  assert.match(
    noticeText({ action: "send", kind: "failed", reason: "declined" }) ?? "",
    /declined in the confirmation dialog; nothing was sent/u,
  );
  assert.match(
    noticeText({ action: "send", kind: "failed", reason: "outcome_unknown" }) ??
      "",
    /repeat the same command/u,
  );
  assert.equal(
    noticeText({
      action: "interrupt",
      code: "storage_conflict",
      kind: "failed",
      reason: "refused",
    }),
    "The Node refused the interrupt (storage_conflict).",
  );
});
