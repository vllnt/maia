import assert from "node:assert/strict";
import test from "node:test";

import {
  initialVoiceCockpitState,
  voiceCockpitReducer,
} from "./voice-cockpit-model.ts";

const proposal = {
  body: "Inspect the current diff.",
  source: "text" as const,
};

void test("text and voice proposals require one explicit pending confirmation", () => {
  const staged = voiceCockpitReducer(initialVoiceCockpitState, {
    proposal,
    type: "stage",
  });
  assert.deepEqual(staged.pending, proposal);
  const refusedReplacement = voiceCockpitReducer(staged, {
    proposal: { ...proposal, body: "Replace the first proposal." },
    type: "stage",
  });
  assert.deepEqual(refusedReplacement.pending, proposal);
  assert.match(refusedReplacement.error ?? "", /current confirmation/u);
});

void test("relay failure preserves the exact proposal for review or cancellation", () => {
  const staged = voiceCockpitReducer(initialVoiceCockpitState, {
    proposal,
    type: "stage",
  });
  const failed = voiceCockpitReducer(staged, {
    message: "The authenticated Pi session relay is unavailable.",
    type: "failed",
  });
  assert.deepEqual(failed.pending, proposal);
});

void test("cancellation removes the pending proposal without inventing delivery", () => {
  const staged = voiceCockpitReducer(initialVoiceCockpitState, {
    proposal,
    type: "stage",
  });
  const cancelled = voiceCockpitReducer(staged, { type: "cancel" });
  assert.equal(cancelled.pending, undefined);
});

void test("scope reset hard-clears draft, pending proposal, and error", () => {
  const populated = {
    draft: "A draft for the old Workspace.",
    error: "Old failure.",
    pending: proposal,
  };
  assert.deepEqual(
    voiceCockpitReducer(populated, { type: "reset" }),
    initialVoiceCockpitState,
  );
});
