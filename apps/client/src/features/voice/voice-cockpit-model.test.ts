import assert from "node:assert/strict";
import test from "node:test";

import {
  initialVoiceCockpitState,
  projectVoiceDockStatus,
  voiceCockpitReducer,
} from "./voice-cockpit-model.ts";

const proposal = {
  body: "Inspect the current diff.",
  commandId: "command_voice_01",
  source: "text" as const,
};

const confirmation = {
  body: proposal.body,
  commandId: proposal.commandId,
  expectedContextRevision: "3",
  expectedWorkspaceRevision: "7",
  expiresAt: "2026-09-03T00:00:30.000Z",
  proof: "a".repeat(43),
  sessionId: "session_voice_01",
  workspaceId: "workspace_voice_01",
};

void test("text and voice proposals require one exact server preview", () => {
  const staged = voiceCockpitReducer(initialVoiceCockpitState, {
    proposal,
    type: "stage",
  });
  assert.deepEqual(staged.pending, proposal);
  assert.equal(staged.previewing, true);
  const refusedReplacement = voiceCockpitReducer(staged, {
    proposal: {
      ...proposal,
      body: "Replace the first proposal.",
      commandId: "command_voice_02",
    },
    type: "stage",
  });
  assert.deepEqual(refusedReplacement.pending, proposal);
  assert.match(refusedReplacement.error ?? "", /current confirmation/u);
});

void test("relay admission requires and preserves the exact server proof", () => {
  const staged = voiceCockpitReducer(initialVoiceCockpitState, {
    proposal,
    type: "stage",
  });
  assert.equal(
    voiceCockpitReducer(staged, {
      commandId: proposal.commandId,
      type: "begin-relay",
    }),
    staged,
  );
  const previewed = voiceCockpitReducer(staged, {
    commandId: proposal.commandId,
    confirmation,
    type: "previewed",
  });
  const relaying = voiceCockpitReducer(previewed, {
    commandId: proposal.commandId,
    type: "begin-relay",
  });
  const duplicateAdmission = voiceCockpitReducer(relaying, {
    commandId: "command_voice_other",
    type: "begin-relay",
  });
  assert.equal(duplicateAdmission, relaying);
  const staleFailure = voiceCockpitReducer(relaying, {
    commandId: "command_voice_stale",
    message: "A stale preview failed.",
    type: "failed",
  });
  assert.equal(staleFailure, relaying);
  const unrelatedFailure = voiceCockpitReducer(relaying, {
    message: "Realtime voice disconnected safely.",
    type: "failed",
  });
  assert.equal(unrelatedFailure.relaying, true);
  const failed = voiceCockpitReducer(relaying, {
    commandId: proposal.commandId,
    message: "The authenticated Pi session relay is unavailable.",
    type: "failed",
  });
  assert.deepEqual(failed.pending, { ...proposal, confirmation });
  assert.equal(failed.relaying, false);
  const dismissed = voiceCockpitReducer(failed, { type: "cancel" });
  assert.equal(dismissed.pending, undefined);
  assert.equal(dismissed.error, undefined);
});

void test("acknowledgement clears a confirmed relay only after admission", () => {
  const staged = voiceCockpitReducer(initialVoiceCockpitState, {
    proposal,
    type: "stage",
  });
  const previewed = voiceCockpitReducer(staged, {
    commandId: proposal.commandId,
    confirmation,
    type: "previewed",
  });
  const relaying = voiceCockpitReducer(previewed, {
    commandId: proposal.commandId,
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

void test("cancellation removes an unconfirmed preview without delivery", () => {
  const staged = voiceCockpitReducer(initialVoiceCockpitState, {
    proposal,
    type: "stage",
  });
  const cancelled = voiceCockpitReducer(staged, { type: "cancel" });
  assert.equal(cancelled.pending, undefined);
  assert.equal(cancelled.previewing, false);
});

void test("voice dock status stays explicit across unavailable and active states", () => {
  const idle = {
    confirmationRequired: false,
    listening: false,
    realtimeAvailable: true,
    realtimeStatus: "disconnected" as const,
    starting: false,
  };
  assert.equal(projectVoiceDockStatus(idle), "Microphone off");
  assert.equal(
    projectVoiceDockStatus({ ...idle, realtimeAvailable: false }),
    "Voice unavailable",
  );
  assert.equal(projectVoiceDockStatus({ ...idle, starting: true }), "Starting");
  assert.equal(
    projectVoiceDockStatus({ ...idle, listening: true }),
    "Listening",
  );
  assert.equal(
    projectVoiceDockStatus({ ...idle, confirmationRequired: true }),
    "Confirmation required",
  );
});

void test("scope reset hard-clears draft, pending proposal, and error", () => {
  const populated = {
    draft: "A draft for the old Workspace.",
    error: "Old failure.",
    pending: proposal,
    previewing: false,
    relaying: false,
  };
  assert.deepEqual(
    voiceCockpitReducer(populated, { type: "reset" }),
    initialVoiceCockpitState,
  );
});
