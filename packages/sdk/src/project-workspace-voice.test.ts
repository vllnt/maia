import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect, Ref } from "effect";

void test("managed voice SDK rejects caller authority and mismatched results", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const parameters = {
        expectedSessionRevision: "1",
        projectId: "project_managed",
        scopeId: "voice_scope_managed",
        sessionId: "session_managed",
        systemPromptSha256: `sha256:${"a".repeat(64)}`,
        toolCallId: "call_managed",
        utterance: "Explain",
      };
      const calls = yield* Ref.make(0);
      const client = createLocalNodeClient({
        request: (envelope) =>
          Effect.runPromise(
            Effect.gen(function* () {
              yield* Ref.update(calls, (count) => count + 1);
              return {
                correlationId: envelope.messageId,
                kind: "response" as const,
                messageId: "response_managed",
                payload: {
                  ok: true as const,
                  result: {
                    commandId: "managed_voice_command",
                    contextRevision: "1",
                    expectedSessionRevision: "1",
                    expiresAt: "2026-09-03T00:00:30.000Z",
                    inputDigest: "b".repeat(64),
                    kind: "confirmation-required",
                    method: "voice.managed-turn.preview",
                    projectId: parameters.projectId,
                    proof: "c".repeat(43),
                    releaseQualified: false,
                    schemaVersion: "maia.voice-managed-turn/v1",
                    sessionId: "session_wrong",
                    target: "pi-managed",
                    turnInput: parameters.utterance,
                    voiceSessionId: parameters.scopeId,
                    workspaceId: "workspace_managed",
                    workspaceRevision: "1",
                  },
                },
                protocolVersion: MAIA_PROTOCOL_VERSION,
              };
            }),
          ),
      });
      const request = (input: typeof parameters) =>
        Effect.tryPromise({
          catch: (error) => error,
          try: () =>
            client.previewVoiceManagedTurn(input, {
              messageId: "request_managed",
            }),
        }).pipe(Effect.flip);
      const invalid = yield* request({
        ...parameters,
        actorId: "actor_other",
      } as typeof parameters);
      assert.ok(invalid instanceof MaiaClientError);
      assert.equal(invalid.code, "invalid_request");
      assert.equal(yield* Ref.get(calls), 0);
      const mismatch = yield* request(parameters);
      assert.ok(mismatch instanceof MaiaClientError);
      assert.equal(mismatch.code, "invalid_response");
      assert.equal(yield* Ref.get(calls), 1);
    }),
  ));

import { createLocalNodeClient, MaiaClientError } from "./index.js";
import { createVoicePiRelayClient } from "./voice-pi-relay.js";

void test("routes typed project and workspace queries through the neutral client", async () => {
  const methods: string[] = [];
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      methods.push(payload.method);
      const result =
        payload.method === "project.list"
          ? { items: [], method: "project.list" }
          : {
              checkouts: [],
              method: "workspace.show",
              workspace: {
                createdAt: "2026-08-09T20:00:00.000Z",
                id: "workspace_01",
                kind: "local-main",
                name: "main",
                projectId: "project_01",
                revision: "1",
                schemaVersion: 1,
                state: "ready",
                updatedAt: "2026-08-09T20:00:00.000Z",
              },
            };
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(methods.length)}`,
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await assert.doesNotReject(
    client.listProjects(
      { afterCursor: "0", limit: 20 },
      { messageId: "request_project_list" },
    ),
  );
  await assert.doesNotReject(
    client.showWorkspace(
      { workspaceId: "workspace_01" },
      { messageId: "request_workspace_show" },
    ),
  );
  assert.deepEqual(methods, ["project.list", "workspace.show"]);
});

void test("routes typed multi-project Workspace operations", async () => {
  const methods: string[] = [];
  const recordedAt = "2026-08-09T20:00:00.000Z";
  const workspace = {
    createdAt: recordedAt,
    id: "workspace_01",
    kind: "local-main",
    name: "main",
    projectId: "project_01",
    revision: "2",
    schemaVersion: 1,
    state: "ready",
    updatedAt: recordedAt,
  } as const;
  const context = {
    contextRevision: "2",
    schemaVersion: 1,
    systemPromptInput: {
      contextRevision: "2",
      focus: { projectId: "project_02", repositoryId: "repository_02" },
      members: [
        {
          projectId: "project_01",
          projectRevision: "1",
          repositoryId: "repository_01",
          repositoryRevision: "1",
        },
        {
          projectId: "project_02",
          projectRevision: "1",
          repositoryId: "repository_02",
          repositoryRevision: "1",
        },
      ],
      schemaVersion: 1,
      workspaceId: workspace.id,
      workspaceRevision: workspace.revision,
    },
    updatedAt: recordedAt,
    workspaceId: workspace.id,
    workspaceRevision: workspace.revision,
  } as const;
  const receipt = (method: string) => ({
    actorId: "actor_local_user",
    aggregateRevision: workspace.revision,
    commandId: "command_01",
    createdAt: recordedAt,
    eventCursor: "2",
    method,
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: workspace.id, type: "workspace" },
    updatedAt: recordedAt,
  });
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      methods.push(payload.method);
      let result: unknown = { context, method: payload.method, workspace };
      if (payload.method === "workspace.membership.attach") {
        result = {
          context,
          delivery: "new",
          membership: {
            projectId: "project_02",
            repositoryId: "repository_02",
            workspaceId: workspace.id,
          },
          method: payload.method,
          receipt: receipt(payload.method),
          workspace,
        };
      }
      if (payload.method === "workspace.select") {
        result = {
          context,
          delivery: "new",
          method: payload.method,
          receipt: receipt(payload.method),
          workspace,
        };
      }
      if (envelope.messageId === "request_bad_attach") {
        result = {
          ...(result as Record<string, unknown>),
          receipt: { ...receipt(payload.method), commandId: "command_other" },
        };
      }
      if (envelope.messageId === "request_bad_select") {
        result = {
          ...(result as Record<string, unknown>),
          context: {
            ...context,
            systemPromptInput: {
              ...context.systemPromptInput,
              focus: {
                projectId: "project_01",
                repositoryId: "repository_01",
              },
            },
          },
        };
      }
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(methods.length)}`,
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await client.attachWorkspaceMembership(
    {
      commandId: "command_01",
      expectedContextRevision: "1",
      expectedWorkspaceRevision: "1",
      projectId: "project_02",
      repositoryId: "repository_02",
      workspaceId: "workspace_01",
    },
    { messageId: "request_workspace_attach" },
  );
  await client.selectWorkspace(
    {
      commandId: "command_01",
      expectedActiveContextRevision: "1",
      expectedActiveWorkspaceId: "workspace_01",
      expectedContextRevision: "1",
      expectedWorkspaceRevision: "1",
      projectId: "project_02",
      repositoryId: "repository_02",
      workspaceId: "workspace_01",
    },
    { messageId: "request_workspace_select" },
  );
  await client.showWorkspaceContext(
    {},
    { messageId: "request_workspace_context" },
  );
  assert.deepEqual(methods, [
    "workspace.membership.attach",
    "workspace.select",
    "workspace.context.show",
  ]);
  const mutation = {
    commandId: "command_01",
    expectedContextRevision: "1",
    expectedWorkspaceRevision: "1",
    projectId: "project_02",
    repositoryId: "repository_02",
    workspaceId: "workspace_01",
  } as const;
  await assert.rejects(
    client.attachWorkspaceMembership(mutation, {
      messageId: "request_bad_attach",
    }),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
  await assert.rejects(
    client.selectWorkspace(
      {
        ...mutation,
        expectedActiveContextRevision: "1",
        expectedActiveWorkspaceId: "workspace_01",
      },
      { messageId: "request_bad_select" },
    ),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});

void test("voice Pi preview, relay, and reconcile forward exact authority", async () => {
  const previewParameters = {
    body: "Inspect the active Workspace.",
    commandId: "command_voice_sdk",
    expectedContextRevision: "3",
    expectedWorkspaceRevision: "7",
    workspaceId: "workspace_voice_sdk",
  } as const;
  const proof = "a".repeat(43);
  const sessionId = "session_voice_sdk";
  const parameters = { ...previewParameters, proof, sessionId } as const;
  const expiresAt = "2026-09-03T00:00:30.000Z";
  const seen: unknown[] = [];
  const makeClient = (mismatch: boolean) =>
    createVoicePiRelayClient({
      request(envelope) {
        const request = envelope.payload as { readonly method: string };
        seen.push(request);
        const workspaceId = mismatch
          ? "workspace_voice_other"
          : parameters.workspaceId;
        const authority = {
          commandId: parameters.commandId,
          contextRevision: parameters.expectedContextRevision,
          expiresAt,
          releaseQualified: false as const,
          schemaVersion: 2 as const,
          sessionId,
          workspaceId,
          workspaceRevision: parameters.expectedWorkspaceRevision,
        };
        let result: unknown = {
          commandId: parameters.commandId,
          contextRevision: parameters.expectedContextRevision,
          delivery: "new" as const,
          method: "voice.pi.relay" as const,
          receipt: {
            actorId: "actor_local_user",
            aggregateRevision: "1",
            commandId: parameters.commandId,
            createdAt: "2026-09-03T00:00:00.000Z",
            eventCursor: "1",
            method: "voice.pi.relay",
            receiptId: "receipt_voice_sdk",
            schemaVersion: 1 as const,
            state: "succeeded" as const,
            target: { id: parameters.sessionId, type: "session" },
            updatedAt: "2026-09-03T00:00:00.000Z",
          },
          releaseQualified: false as const,
          schemaVersion: 2 as const,
          sessionId: parameters.sessionId,
          workspaceId,
          workspaceRevision: parameters.expectedWorkspaceRevision,
        };
        if (request.method === "voice.pi.relay.preview")
          result = {
            ...authority,
            method: "voice.pi.relay.preview" as const,
            proof,
          };
        if (request.method === "voice.pi.relay.reconcile")
          result = {
            ...authority,
            method: "voice.pi.relay.reconcile" as const,
            state: "previewed" as const,
          };
        return Promise.resolve({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_voice_sdk",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        });
      },
    });

  const client = makeClient(false);
  const preview = await client.previewVoiceToPi(previewParameters, {
    messageId: "request_voice_sdk_preview",
  });
  const result = await client.relayVoiceToPi(
    { ...parameters, proof: preview.proof, sessionId: preview.sessionId },
    { messageId: "request_voice_sdk" },
  );
  const reconciled = await client.reconcileVoiceToPi(
    { commandId: parameters.commandId },
    { messageId: "request_voice_sdk_reconcile" },
  );
  assert.equal(result.sessionId, parameters.sessionId);
  assert.equal(reconciled.state, "previewed");
  assert.deepEqual(
    seen.map((value) => (value as { readonly method: string }).method),
    ["voice.pi.relay.preview", "voice.pi.relay", "voice.pi.relay.reconcile"],
  );
  await assert.rejects(
    makeClient(true).previewVoiceToPi(previewParameters, {
      messageId: "request_voice_sdk_bad",
    }),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});
