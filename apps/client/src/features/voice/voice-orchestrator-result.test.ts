import assert from "node:assert/strict";
import test from "node:test";

import type {
  VoiceOrchestratorCallResult,
  VoicePiRelayRecoveryRegistry,
} from "@maiaos/client-core/single-session";
import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";

import {
  initialVoiceCockpitState,
  type VoiceCockpitAction,
  voiceCockpitReducer,
} from "./voice-cockpit-model.ts";
import { stageVoiceOrchestratorResult } from "./voice-orchestrator-result.ts";

const scope = {
  authority: { method: "workspace.context.show" },
  context: {
    contextRevision: "3",
    schemaVersion: 1,
    systemPromptInput: {
      contextRevision: "3",
      focus: { projectId: "project_01", repositoryId: "repository_01" },
      members: [
        {
          projectId: "project_01",
          projectRevision: "1",
          repositoryId: "repository_01",
          repositoryRevision: "1",
        },
      ],
      schemaVersion: 1,
      workspaceId: "workspace_01",
      workspaceRevision: "7",
    },
    updatedAt: "2026-09-03T00:00:00.000Z",
    workspaceId: "workspace_01",
    workspaceRevision: "7",
  },
  key: "workspace_01/7/3",
  schemaVersion: 1,
  workspace: {
    createdAt: "2026-09-03T00:00:00.000Z",
    id: "workspace_01",
    kind: "local-main",
    name: "main",
    projectId: "project_01",
    revision: "7",
    schemaVersion: 1,
    state: "ready",
    updatedAt: "2026-09-03T00:00:00.000Z",
  },
} as const satisfies WorkspaceScope;

const absent = (): null => JSON.parse("null") as null;

const result = {
  interaction: {
    body: "Inspect only the selected Workspace.",
    confirmation: {
      commandId: "voice_call_01",
      contextRevision: "3",
      expiresAt: "2026-09-03T00:00:30.000Z",
      method: "voice.pi.relay.preview",
      proof: "a".repeat(43),
      releaseQualified: false,
      schemaVersion: 2,
      sessionId: "session_01",
      workspaceId: "workspace_01",
      workspaceRevision: "7",
    },
    kind: "confirmation-required",
  },
  method: "voice.orchestrator.tool.call",
  modelResult: {
    action: "ask",
    error: absent(),
    interaction: {
      applyMethod: "voice.pi.relay",
      kind: "confirmation-required",
      previewId: "voice_call_01",
      requiresTrustedGesture: true,
    },
    receipt: absent(),
    releaseQualified: false,
    schemaVersion: "maia.voice-tool-result/v1",
    status: "confirmation-required",
  },
  releaseQualified: false,
  schemaVersion: "maia.voice-orchestrator-call/v1",
  scopeId: "voice_scope_01",
} as const satisfies VoiceOrchestratorCallResult;

const recoveries = (present = false): VoicePiRelayRecoveryRegistry => ({
  get: () => (present ? { record: {} as never } : {}),
  put: () => false,
  remove: () => false,
});

void test("a matching Node tool preview becomes one exact confirmation", () => {
  const actions: VoiceCockpitAction[] = [];
  const admitted: string[] = [];
  const accepted = stageVoiceOrchestratorResult({
    admission: {
      tryAdmit: (commandId) => {
        admitted.push(commandId);
        return true;
      },
    },
    dispatch: (action) => actions.push(action),
    recoveries: recoveries(),
    result,
    scope,
  });

  assert.equal(accepted, true);
  assert.deepEqual(admitted, [result.interaction.confirmation.commandId]);
  assert.equal(actions[0]?.type, "stage");
  const previewed = actions[1];
  assert.ok(previewed?.type === "previewed");
  assert.deepEqual(previewed.confirmation, {
    body: result.interaction.body,
    commandId: result.interaction.confirmation.commandId,
    expectedContextRevision: result.interaction.confirmation.contextRevision,
    expectedWorkspaceRevision:
      result.interaction.confirmation.workspaceRevision,
    expiresAt: result.interaction.confirmation.expiresAt,
    proof: result.interaction.confirmation.proof,
    sessionId: result.interaction.confirmation.sessionId,
    workspaceId: result.interaction.confirmation.workspaceId,
  });
});

void test("Node tool rejection stays visible without admitting or replacing a pending relay", () => {
  const message = "The Maia Node voice action is unavailable.";
  const actions: VoiceCockpitAction[] = [];
  let admissions = 0;
  assert.equal(
    stageVoiceOrchestratorResult({
      admission: {
        tryAdmit: () => {
          admissions += 1;
          return true;
        },
      },
      dispatch: (action) => actions.push(action),
      recoveries: recoveries(),
      result: {
        ...result,
        interaction: absent(),
        modelResult: {
          ...result.modelResult,
          error: { code: "bridge_unavailable", message },
          interaction: absent(),
          status: "rejected",
        },
      },
      scope,
    }),
    false,
  );
  assert.equal(admissions, 0);
  assert.deepEqual(actions, [{ message, type: "failed" }]);
  const pending = {
    body: "Previously confirmed request",
    commandId: "voice_pending_01",
    source: "voice" as const,
  };
  const state = actions.reduce(voiceCockpitReducer, {
    ...initialVoiceCockpitState,
    pending,
    relaying: true,
  });
  assert.equal(state.error, message);
  assert.equal(state.pending, pending);
  assert.equal(state.relaying, true);
});

void test("stale authority and occupied recovery reject without admission", () => {
  [
    {
      recoveries: recoveries(),
      scope: { ...scope, workspace: { ...scope.workspace, revision: "8" } },
    },
    { recoveries: recoveries(true), scope },
  ].forEach((input) => {
    const actions: VoiceCockpitAction[] = [];
    let admissions = 0;
    assert.equal(
      stageVoiceOrchestratorResult({
        admission: {
          tryAdmit: () => {
            admissions += 1;
            return true;
          },
        },
        dispatch: (action) => actions.push(action),
        result,
        ...input,
      }),
      false,
    );
    assert.equal(admissions, 0);
    assert.deepEqual(actions, [
      {
        message: "The Maia Node voice confirmation is stale or busy.",
        type: "failed",
      },
    ]);
  });
});
