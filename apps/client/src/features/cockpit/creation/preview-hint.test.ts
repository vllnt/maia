import assert from "node:assert/strict";
import test from "node:test";

import { previewHint } from "./preview-hint.ts";

void test("a disabled Preview says what the draft still needs", () => {
  assert.equal(
    previewHint(true, "single", { text: "" }),
    "Choose a Project to preview.",
  );
  const chosen = { projectId: "project_1", text: "" };
  assert.equal(previewHint(true, "single", chosen), undefined);
  assert.equal(
    previewHint(true, "bulk", chosen),
    "Write one task per line to preview.",
  );
  assert.equal(
    previewHint(true, "bulk", { ...chosen, text: "Fix the build" }),
    undefined,
  );
  // A Node that went away says so in its own alert.
  assert.equal(previewHint(false, "single", { text: "" }), undefined);
});
