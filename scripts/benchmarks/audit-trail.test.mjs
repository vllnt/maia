import assert from "node:assert/strict";
import test from "node:test";

import { verdictOf } from "./audit-trail.mjs";
import { StoryFailure } from "./onboarding-drive.mjs";

void test("the audit-trail verifier's pass passes the story", () => {
  assert.doesNotThrow(() => {
    verdictOf(0, '{"result":"pass","story":"audit-trail"}\n', "");
  });
});

void test("a verifier failure fails the story in the verifier's words", () => {
  assert.throws(
    () => {
      verdictOf(
        1,
        '{"reason":"0 project.archive.confirm receipts, not one","result":"fail","story":"audit-trail"}\n',
        "",
      );
    },
    (error) =>
      error instanceof StoryFailure &&
      error.message ===
        "the audit-trail verifier: 0 project.archive.confirm receipts, not one",
  );
});

void test("a verifier that cannot judge, or crashes, blocks the story", () => {
  [
    [
      3,
      '{"reason":"no fixture","result":"unsupported","story":"audit-trail"}\n',
      "",
    ],
    [1, "", "TypeError: boom"],
    [137, "", ""],
  ].forEach(([code, stdout, stderr]) => {
    assert.throws(
      () => {
        verdictOf(Number(code), String(stdout), String(stderr));
      },
      (error) => error instanceof Error && !(error instanceof StoryFailure),
    );
  });
});
