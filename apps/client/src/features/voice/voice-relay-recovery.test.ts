import assert from "node:assert/strict";
import test from "node:test";

import {
  makeVoicePiRelayRecoveryRegistry,
  type VoicePiRelayRecoveryRecord,
} from "@maiaos/client-core/single-session";
import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { Effect } from "effect";

import {
  initialVoiceCockpitState,
  type VoiceCockpitAction,
  voiceCockpitReducer,
  type VoiceCockpitState,
} from "./voice-cockpit-model.ts";
import {
  confirmVoiceRelay,
  dismissPendingVoiceRelay,
  reconcileVoiceRelayRecovery,
  type VoiceRelayAttempt,
  type VoiceRelayLifecycleInput,
  type VoiceRelayRecoveryState,
} from "./voice-relay-recovery.ts";

const scope = {
  context: {
    systemPromptInput: {
      focus: {
        projectId: "project_voice_recovery",
        repositoryId: "repository_voice_recovery",
      },
    },
  },
  key: "workspace_voice_recovery/7/3",
  workspace: { id: "workspace_voice_recovery" },
} as WorkspaceScope;

const record: VoicePiRelayRecoveryRecord = {
  confirmation: {
    body: "Inspect this exact recovered message.",
    commandId: "command_voice_recovery",
    expectedContextRevision: "3",
    expectedWorkspaceRevision: "7",
    expiresAt: "2026-09-03T00:00:30.000Z",
    proof: "a".repeat(43),
    sessionId: "session_voice_recovery",
    workspaceId: "workspace_voice_recovery",
  },
  source: "voice",
};

const reconcileResult = (state: VoiceRelayRecoveryState) => ({
  commandId: record.confirmation.commandId,
  contextRevision: record.confirmation.expectedContextRevision,
  expiresAt: record.confirmation.expiresAt,
  method: "voice.pi.relay.reconcile" as const,
  releaseQualified: false as const,
  schemaVersion: 2 as const,
  sessionId: record.confirmation.sessionId,
  state,
  workspaceId: record.confirmation.workspaceId,
  workspaceRevision: record.confirmation.expectedWorkspaceRevision,
});

const makeHarness = (recoveryState: VoiceRelayRecoveryState) => {
  let admitted: string | undefined = record.confirmation.commandId;
  let current = true;
  let relayCalls = 0;
  let reconcileCalls = 0;
  let state: VoiceCockpitState = initialVoiceCockpitState;
  const token = Symbol("voice-relay-recovery");
  const recoveries = makeVoicePiRelayRecoveryRegistry();
  assert.equal(recoveries.put(scope, record), true);

  const proposal = {
    admission: {
      release: (commandId: string) => {
        if (admitted === commandId) admitted = undefined;
      },
    },
    dispatch: (action: VoiceCockpitAction) => {
      state = voiceCockpitReducer(state, action);
    },
    get state() {
      return state;
    },
  };
  const input = {
    platform: {
      piRelay: {
        preview: () => Effect.die("preview is not used during recovery"),
        reconcile: () =>
          Effect.sync(() => {
            reconcileCalls += 1;
            return reconcileResult(recoveryState);
          }),
        relay: () =>
          Effect.sync(() => {
            relayCalls += 1;
            return undefined as never;
          }),
      },
      sessionAvailability: "desktop-local" as const,
    },
    proposal,
    recoveries,
    scope,
    scopeGuard: {
      capture: () => token,
      isCurrent: (candidate: symbol) => current && candidate === token,
    },
  } satisfies VoiceRelayLifecycleInput;

  return {
    admit: (commandId: string) => {
      if (admitted !== undefined) return false;
      admitted = commandId;
      return true;
    },
    admitted: () => admitted,
    input,
    reconcileCalls: () => reconcileCalls,
    record,
    recoveries,
    recoveryInput: {
      ...input,
      record,
      recoveryScope: scope,
      scopeToken: token,
    },
    relayCalls: () => relayCalls,
    setCurrent: (value: boolean) => {
      current = value;
    },
    state: () => state,
  };
};

(["prepared", "previewed"] as const).forEach((recoveryState) => {
  void test(`recovered ${recoveryState} relay waits for explicit reconfirmation`, async () => {
    const harness = makeHarness(recoveryState);

    await Effect.runPromise(reconcileVoiceRelayRecovery(harness.recoveryInput));

    assert.equal(harness.reconcileCalls(), 1);
    assert.equal(harness.relayCalls(), 0);
    assert.equal(harness.state().relaying, false);
    assert.deepEqual(
      harness.state().pending?.confirmation,
      record.confirmation,
    );

    const relayAttempt: VoiceRelayAttempt = { current: undefined };
    const confirmed = confirmVoiceRelay(harness.input, relayAttempt);
    assert.equal(harness.state().relaying, true);
    assert.equal(harness.relayCalls(), 0);
    await Effect.runPromise(confirmed);

    assert.equal(harness.relayCalls(), 1);
    assert.equal(harness.state().pending, undefined);
    assert.equal(harness.admitted(), undefined);
    assert.equal(relayAttempt.current, undefined);
    assert.equal(harness.recoveries.get(scope).record, undefined);
  });
});

void test("outcome-unknown recovery stays non-dispatchable and can be dismissed", async () => {
  const harness = makeHarness("outcome-unknown");

  await Effect.runPromise(reconcileVoiceRelayRecovery(harness.recoveryInput));

  assert.equal(harness.relayCalls(), 0);
  assert.equal(harness.state().pending?.confirmation, undefined);
  assert.match(harness.state().error ?? "", /delivery is uncertain/u);
  dismissPendingVoiceRelay(harness.input, { current: undefined });
  assert.equal(harness.state().pending, undefined);
  assert.equal(harness.admitted(), undefined);
  assert.equal(harness.recoveries.get(scope).record, undefined);
  assert.equal(harness.admit("command_voice_after_dismissal"), true);
});

void test("stale recovery callbacks cannot restore or dispatch a relay", async () => {
  const harness = makeHarness("prepared");
  harness.setCurrent(false);

  await Effect.runPromise(reconcileVoiceRelayRecovery(harness.recoveryInput));

  assert.equal(harness.reconcileCalls(), 1);
  assert.equal(harness.relayCalls(), 0);
  assert.deepEqual(harness.state(), initialVoiceCockpitState);
  assert.equal(harness.recoveries.get(scope).record, record);
});

void test("dismissal cannot race an admitted relay dispatch", async () => {
  const harness = makeHarness("prepared");
  await Effect.runPromise(reconcileVoiceRelayRecovery(harness.recoveryInput));
  const relayAttempt: VoiceRelayAttempt = { current: undefined };
  const inputWithRenderSnapshot = {
    ...harness.input,
    proposal: { ...harness.input.proposal, state: harness.state() },
  } satisfies VoiceRelayLifecycleInput;
  const confirmed = confirmVoiceRelay(inputWithRenderSnapshot, relayAttempt);

  dismissPendingVoiceRelay(inputWithRenderSnapshot, relayAttempt);
  assert.equal(harness.state().relaying, true);
  assert.equal(harness.admitted(), record.confirmation.commandId);
  assert.deepEqual(harness.recoveries.get(scope).record, record);
  await Effect.runPromise(confirmed);
  assert.equal(harness.relayCalls(), 1);
  assert.equal(harness.state().pending, undefined);
});
