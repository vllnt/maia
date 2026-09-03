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

void test("relay failure preserves the exact proposal and stable command identity", () => {
  const staged = voiceCockpitReducer(initialVoiceCockpitState, {
    proposal,
    type: "stage",
  });
  const relaying = voiceCockpitReducer(staged, {
    commandId: "command_voice_01",
    type: "begin-relay",
  });
  const duplicateAdmission = voiceCockpitReducer(relaying, {
    commandId: "command_voice_other",
    type: "begin-relay",
  });
  assert.equal(duplicateAdmission, relaying);
  const failed = voiceCockpitReducer(relaying, {
    message: "The authenticated Pi session relay is unavailable.",
    sessionId: "session_voice_01",
    type: "failed",
  });
  assert.deepEqual(failed.pending, {
    ...proposal,
    commandId: "command_voice_01",
    sessionId: "session_voice_01",
  });
  assert.equal(failed.relaying, false);
});

void test("acknowledgement clears a confirmed relay only after admission", () => {
  const staged = voiceCockpitReducer(initialVoiceCockpitState, {
    proposal,
    type: "stage",
  });
  const relaying = voiceCockpitReducer(staged, {
    commandId: "command_voice_01",
    type: "begin-relay",
  });
  assert.equal(voiceCockpitReducer(relaying, { type: "cancel" }), relaying);
  const acknowledged = voiceCockpitReducer(relaying, {
    type: "acknowledged",
  });
  assert.equal(acknowledged.pending, undefined);
  assert.equal(acknowledged.relaying, false);
  assert.equal(acknowledged.notice, "Pi acknowledged the message.");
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
    relaying: false,
  };
  assert.deepEqual(
    voiceCockpitReducer(populated, { type: "reset" }),
    initialVoiceCockpitState,
  );
});
