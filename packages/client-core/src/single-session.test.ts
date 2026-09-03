import assert from "node:assert/strict";
import test from "node:test";

import {
  createLocalNodeClient,
  MAIA_PROTOCOL_VERSION,
  type MaiaTransport,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  makeVoicePiRelayService,
  MAX_VOICE_PROPOSAL_BYTES,
  REALTIME_GATEWAY_URL,
  SingleSessionClientError,
  validateRealtimeSetup,
  validateVoiceProposal,
} from "./single-session.js";
import type { WorkspaceScope } from "./workspace-scope.js";

const validSetup = {
  expiresAt: 1060,
  token: "vcst_0123456789abcdefghijklmnop",
  tools: [],
  url: REALTIME_GATEWAY_URL,
} as const;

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

void test("Pi relay resolves one exact Workspace Session and sends one authority snapshot", async () => {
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
    voiceSystemPrompt: "Workspace context.",
    voiceSystemPromptVersion: 1,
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
  let sessionPage = 0;
  const transport: MaiaTransport = {
    request: (envelope) => {
      requests.push(envelope.payload);
      const method = (envelope.payload as { readonly method: string }).method;
      if (method === "session.list") sessionPage += 1;
      const result =
        method === "session.list"
          ? {
              items:
                sessionPage === 1
                  ? []
                  : [
                      {
                        createdAt: "2026-09-03T00:00:00.000Z",
                        id: "session_voice",
                        profile: "pi-rpc",
                        projectId: "project_voice",
                        revision: "2",
                        runtime: "pi",
                        schemaVersion: 3,
                        state: "running",
                        updatedAt: "2026-09-03T00:00:00.000Z",
                        workspaceId: "workspace_voice",
                        workspaceRevision: "7",
                      },
                    ],
              method: "session.list",
              ...(sessionPage === 1 ? { nextCursor: "100" } : {}),
            }
          : {
              commandId: "command_voice",
              contextRevision: "3",
              delivery: "new",
              method: "voice.pi.relay",
              receipt: {
                actorId: "actor_local_user",
                aggregateRevision: "2",
                commandId: "command_voice",
                createdAt: "2026-09-03T00:00:01.000Z",
                eventCursor: "2",
                method: "voice.pi.relay",
                receiptId: "receipt_voice",
                schemaVersion: 1,
                state: "succeeded",
                target: { id: "session_voice", type: "session" },
                updatedAt: "2026-09-03T00:00:01.000Z",
              },
              releaseQualified: false,
              schemaVersion: 1,
              sessionId: "session_voice",
              workspaceId: "workspace_voice",
              workspaceRevision: "7",
            };
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${method.replaceAll(".", "_")}`,
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  };

  const result = await Effect.runPromise(
    makeVoicePiRelayService(createLocalNodeClient(transport)).relay({
      body: "Inspect the exact Workspace.",
      commandId: "command_voice",
      scope,
    }),
  );
  assert.equal(result.sessionId, "session_voice");
  assert.deepEqual(requests, [
    {
      method: "session.list",
      parameters: { afterCursor: "0", limit: 100, projectId: "project_voice" },
    },
    {
      method: "session.list",
      parameters: {
        afterCursor: "100",
        limit: 100,
        projectId: "project_voice",
      },
    },
    {
      method: "voice.pi.relay",
      parameters: {
        body: "Inspect the exact Workspace.",
        commandId: "command_voice",
        expectedContextRevision: "3",
        expectedWorkspaceRevision: "7",
        sessionId: "session_voice",
        workspaceId: "workspace_voice",
      },
    },
  ]);
});
