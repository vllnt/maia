import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION, type MaiaTransport } from "@maiaos/sdk";
import {
  VOICE_ORCHESTRATOR_TOOL_DEFINITIONS,
  type VoiceOrchestratorClient,
  type VoiceOrchestratorContextShowResult,
} from "@maiaos/sdk/voice-orchestrator";
import { createVoicePiRelayClient } from "@maiaos/sdk/voice-pi-relay";
import { Effect } from "effect";

import type { WorkspaceScope } from "../workspace-scope/index.js";

import {
  makeVoiceOrchestratorService,
  makeVoicePiRelayRecoveryRegistry,
  makeVoicePiRelayService,
  MAX_VOICE_PROPOSAL_BYTES,
  REALTIME_GATEWAY_URL,
  SingleSessionClientError,
  validateRealtimeSetup,
  validateVoiceProposal,
} from "./single-session.js";

const validSetup = {
  expiresAt: 1060,
  token: "vcst_0123456789abcdefghijklmnop",
  tools: [],
  url: REALTIME_GATEWAY_URL,
} as const;

const recoveryScopeFor = (input: {
  readonly projectId: string;
  readonly repositoryId: string;
  readonly revision: string;
  readonly workspaceId: string;
}): WorkspaceScope =>
  ({
    context: {
      contextRevision: input.revision,
      systemPromptInput: {
        focus: {
          projectId: input.projectId,
          repositoryId: input.repositoryId,
        },
      },
    },
    key: `${input.workspaceId}/${input.revision}`,
    workspace: { id: input.workspaceId, revision: input.revision },
  }) as WorkspaceScope;

void test("voice proposals preserve their exact bounded text", async () => {
  const input = { body: "  Keep the intentional spacing.  " };
  assert.deepEqual(
    await Effect.runPromise(validateVoiceProposal(input)),
    input,
  );
});

void test("voice proposals reject empty and oversized text", async () => {
  await Promise.all(
    [{ body: "   " }, { body: "x".repeat(MAX_VOICE_PROPOSAL_BYTES + 1) }].map(
      async (input) => {
        const error = await Effect.runPromise(
          Effect.flip(validateVoiceProposal(input)),
        );
        assert.ok(error instanceof SingleSessionClientError);
        assert.equal(error.capability, "voice.proposal");
      },
    ),
  );
});

void test("realtime setup accepts only the exact short-lived Gateway boundary", async () => {
  assert.deepEqual(
    await Effect.runPromise(validateRealtimeSetup(validSetup, 1000)),
    validSetup,
  );
  await Promise.all(
    [
      { ...validSetup, token: "long_lived_gateway_key" },
      { ...validSetup, tools: [{ name: "shell" }] },
      { ...validSetup, expiresAt: 2000 },
      { token: validSetup.token, tools: [], url: validSetup.url },
      { ...validSetup, url: "wss://example.com/realtime" },
      { ...validSetup, url: `${validSetup.url}&unexpected=true` },
      { ...validSetup, apiKey: "must-not-cross-the-boundary" },
    ].map(async (value) => {
      const error = await Effect.runPromise(
        Effect.flip(validateRealtimeSetup(value, 1000)),
      );
      assert.equal(error.reason, "protocol_rejected");
    }),
  );
});

void test("realtime tokens accept live Gateway lengths within the 2 KiB bound", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach([732, 2048], (length) => {
        const setup = {
          ...validSetup,
          token: `vcst_${"a".repeat(length - 5)}`,
        };
        return validateRealtimeSetup(setup, 1000).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              assert.deepEqual(result, setup);
            }),
          ),
        );
      });
      const error = yield* Effect.flip(
        validateRealtimeSetup(
          { ...validSetup, token: `vcst_${"a".repeat(2044)}` },
          1000,
        ),
      );
      assert.equal(error.reason, "protocol_rejected");
    }),
  ));

void test("voice orchestrator context must match the current Workspace fence", async () => {
  const context: VoiceOrchestratorContextShowResult = {
    method: "voice.orchestrator.context.show",
    releaseQualified: false,
    schemaVersion: "maia.voice-orchestrator-context/v1",
    scope: {
      contextRevision: "1",
      id: "voice_scope_client_core_01",
      workspaceId: "workspace_a",
      workspaceRevision: "1",
    },
    systemPrompt: "Maia Node authoritative prompt.",
    systemPromptSha256:
      "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    systemPromptVersion: 1,
    tools: VOICE_ORCHESTRATOR_TOOL_DEFINITIONS,
  };
  const client: VoiceOrchestratorClient = {
    callVoiceOrchestratorTool: () => Promise.reject(new Error("unused")),
    showVoiceOrchestratorContext: () => Promise.resolve(context),
  };
  const service = makeVoiceOrchestratorService(client);
  const scope = recoveryScopeFor({
    projectId: "project_a",
    repositoryId: "repository_a",
    revision: "1",
    workspaceId: "workspace_a",
  });

  assert.deepEqual(await Effect.runPromise(service.context(scope)), context);
  const stale = await Effect.runPromise(
    Effect.flip(
      service.context({
        ...scope,
        workspace: { ...scope.workspace, revision: "2" },
      }),
    ),
  );
  assert.equal(stale.capability, "voice.orchestrator");
  assert.equal(stale.reason, "stale");
});

void test("Pi relay previews server authority before sending the exact confirmed request", async () => {
  const scope = {
    authority: { method: "workspace.context.show" },
    context: {
      contextRevision: "3",
      schemaVersion: 1,
      systemPromptInput: {
        contextRevision: "3",
        focus: { projectId: "project_voice", repositoryId: "repository_voice" },
        members: [
          {
            projectId: "project_voice",
            projectRevision: "2",
            repositoryId: "repository_voice",
            repositoryRevision: "4",
          },
        ],
        schemaVersion: 1,
        workspaceId: "workspace_voice",
        workspaceRevision: "7",
      },
      updatedAt: "2026-09-03T00:00:00.000Z",
      workspaceId: "workspace_voice",
      workspaceRevision: "7",
    },
    key: "workspace_voice/7/3",
    schemaVersion: 1,
    workspace: {
      createdAt: "2026-09-03T00:00:00.000Z",
      id: "workspace_voice",
      kind: "local-main",
      name: "Voice",
      projectId: "project_voice",
      revision: "7",
      schemaVersion: 1,
      state: "ready",
      updatedAt: "2026-09-03T00:00:00.000Z",
    },
  } satisfies WorkspaceScope;
  const requests: unknown[] = [];
  const common = {
    commandId: "command_voice",
    contextRevision: "3",
    expiresAt: "2026-09-03T00:00:30.000Z",
    releaseQualified: false,
    schemaVersion: 2,
    sessionId: "session_voice",
    workspaceId: "workspace_voice",
    workspaceRevision: "7",
  } as const;
  const transport: MaiaTransport = {
    request: (envelope) => {
      requests.push(envelope.payload);
      const method = (envelope.payload as { readonly method: string }).method;
      let result: unknown = {
        commandId: common.commandId,
        contextRevision: common.contextRevision,
        delivery: "new" as const,
        method: "voice.pi.relay" as const,
        receipt: {
          actorId: "actor_local_user",
          aggregateRevision: "2",
          commandId: common.commandId,
          createdAt: "2026-09-03T00:00:01.000Z",
          eventCursor: "2",
          method: "voice.pi.relay" as const,
          receiptId: "receipt_voice",
          schemaVersion: 1 as const,
          state: "succeeded" as const,
          target: { id: common.sessionId, type: "session" as const },
          updatedAt: "2026-09-03T00:00:01.000Z",
        },
        releaseQualified: false as const,
        schemaVersion: 2 as const,
        sessionId: common.sessionId,
        workspaceId: common.workspaceId,
        workspaceRevision: common.workspaceRevision,
      };
      if (method === "voice.pi.relay.preview")
        result = { ...common, method, proof: "a".repeat(43) };
      if (method === "voice.pi.relay.reconcile")
        result = { ...common, method, state: "acknowledged" as const };
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${method.replaceAll(".", "_")}`,
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  };

  const service = makeVoicePiRelayService(createVoicePiRelayClient(transport));
  const confirmation = await Effect.runPromise(
    service.preview({
      body: "Inspect the exact Workspace.",
      commandId: common.commandId,
      scope,
    }),
  );
  const result = await Effect.runPromise(service.relay(confirmation));
  const reconciled = await Effect.runPromise(
    service.reconcile(common.commandId),
  );

  assert.equal(result.sessionId, common.sessionId);
  assert.equal(reconciled.state, "acknowledged");
  assert.deepEqual(requests, [
    {
      method: "voice.pi.relay.preview",
      parameters: {
        body: confirmation.body,
        commandId: common.commandId,
        expectedContextRevision: "3",
        expectedWorkspaceRevision: "7",
        workspaceId: common.workspaceId,
      },
    },
    {
      method: "voice.pi.relay",
      parameters: {
        body: confirmation.body,
        commandId: common.commandId,
        expectedContextRevision: "3",
        expectedWorkspaceRevision: "7",
        proof: confirmation.proof,
        sessionId: common.sessionId,
        workspaceId: common.workspaceId,
      },
    },
    {
      method: "voice.pi.relay.reconcile",
      parameters: { commandId: common.commandId },
    },
  ]);
});

void test("relay recovery keeps exact A identity across A to B to A scope changes", () => {
  const firstA = recoveryScopeFor({
    projectId: "project_a",
    repositoryId: "repository_a",
    revision: "1",
    workspaceId: "workspace_a",
  });
  const scopeB = recoveryScopeFor({
    projectId: "project_b",
    repositoryId: "repository_b",
    revision: "1",
    workspaceId: "workspace_b",
  });
  const returnedA = recoveryScopeFor({
    projectId: "project_a",
    repositoryId: "repository_a",
    revision: "9",
    workspaceId: "workspace_a",
  });
  const record = {
    confirmation: {
      body: "Preserve exact A.",
      commandId: "command_scope_a",
      expectedContextRevision: "2",
      expectedWorkspaceRevision: "1",
      expiresAt: "2026-09-03T00:00:30.000Z",
      proof: "a".repeat(43),
      sessionId: "session_a",
      workspaceId: "workspace_a",
    },
    source: "voice" as const,
  };
  const registry = makeVoicePiRelayRecoveryRegistry();

  assert.equal(registry.put(firstA, record), true);
  assert.equal(registry.get(scopeB).record, undefined);
  assert.equal(registry.get(returnedA).record, record);
  assert.equal(
    registry.put(returnedA, {
      ...record,
      confirmation: { ...record.confirmation, commandId: "command_new" },
    }),
    false,
  );
  assert.equal(registry.get(firstA).record, record);
  registry.remove(returnedA, "command_other");
  assert.equal(registry.get(firstA).record, record);
  registry.remove(returnedA, record.confirmation.commandId);
  assert.equal(registry.get(firstA).record, undefined);
});
