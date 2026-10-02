import { it } from "@effect/vitest";
import type { WorkspaceContextShowResult } from "@maiaos/protocol";
import { MAX_VOICE_ORCHESTRATOR_TOOL_CALLS } from "@maiaos/protocol/voice-orchestrator";
import { VOICE_PI_RELAY_PROOF_TTL_MS } from "@maiaos/protocol/voice-pi-relay";
import { Clock, Effect, Ref } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors.js";
import type { NodeDatabaseResource } from "../storage/database/node-database.js";

import { makeVoiceOrchestratorService } from "./orchestrator.js";

const recordedAt = "2026-09-01T00:00:00.000Z";
const projection: WorkspaceContextShowResult = {
  context: {
    contextRevision: "1",
    schemaVersion: 1,
    systemPromptInput: {
      contextRevision: "1",
      focus: { projectId: "project_test", repositoryId: "repository_test" },
      members: [
        {
          projectId: "project_test",
          projectRevision: "1",
          repositoryId: "repository_test",
          repositoryRevision: "1",
        },
      ],
      schemaVersion: 1,
      workspaceId: "workspace_test",
      workspaceRevision: "1",
    },
    updatedAt: recordedAt,
    workspaceId: "workspace_test",
    workspaceRevision: "1",
  },
  method: "workspace.context.show",
  workspace: {
    createdAt: recordedAt,
    id: "workspace_test",
    kind: "local-main",
    name: "main",
    projectId: "project_test",
    revision: "1",
    schemaVersion: 1,
    state: "ready",
    updatedAt: recordedAt,
  },
};
type PreviewInput = Parameters<
  NodeDatabaseResource["previewManagedVoiceTurn"]
>[0];
const fixture = Effect.gen(function* () {
  const current = yield* Ref.make(projection);
  const writes = yield* Ref.make<readonly PreviewInput[]>([]);
  const failPreview = yield* Ref.make(false);
  const service = yield* makeVoiceOrchestratorService({
    database: {
      dispatchManagedVoiceTurn: () => Effect.die("Unexpected dispatch"),
      previewManagedVoiceTurn: (input) =>
        Effect.gen(function* () {
          yield* Ref.update(writes, (values) => [...values, input]);
          if (yield* Ref.get(failPreview))
            return yield* Effect.fail(
              makeNodeRuntimeError("storage_failed", "Uncertain preview write"),
            );
          return {
            commandId: input.commandId,
            contextRevision: input.voice.contextRevision,
            expectedSessionRevision: input.expectedSessionRevision,
            expiresAt: input.voice.expiresAt,
            inputDigest: "a".repeat(64),
            kind: "confirmation-required" as const,
            projectId: input.projectId,
            proof: input.proof,
            sessionId: input.sessionId,
            target: "pi-managed" as const,
            turnInput: input.utterance.trim(),
            turnSendSupported: false as const,
            voiceSessionId: input.voice.id,
            workspaceId: input.voice.workspaceId,
            workspaceRevision: input.voice.workspaceRevision,
          };
        }),
      previewVoicePiRelay: () => Effect.die("External relay must not be used"),
      showActiveWorkspaceContext: () => Ref.get(current),
    },
    pi: { wakeSession: () => Effect.void },
    status: Effect.fail(
      makeNodeRuntimeError("internal_error", "Unused status"),
    ),
  });
  const context = yield* service.showContext;
  const parameters = {
    expectedSessionRevision: "4",
    projectId: "project_test",
    scopeId: context.scope.id,
    sessionId: "session_test",
    systemPromptSha256: context.systemPromptSha256,
    toolCallId: "call_managed_test",
    utterance: "Explain this project",
  };
  return { context, current, failPreview, parameters, service, writes };
});

it.effect(
  "binds managed preview to Node context, actor, proof and original bounded expiry",
  () =>
    Effect.gen(function* () {
      const issuedAt = yield* Clock.currentTimeMillis;
      const { context, parameters, service, writes } = yield* fixture;
      yield* TestClock.adjust("10 seconds");
      const result = yield* service.prepareManagedTurn(parameters);
      const retry = yield* service.prepareManagedTurn(parameters);
      const captured = yield* Ref.get(writes);
      expect(captured[0]).toMatchObject({
        actorId: "actor_local_user",
        expectedSessionRevision: "4",
        projectId: "project_test",
        sessionId: parameters.sessionId,
        utterance: parameters.utterance,
        voice: {
          ...context.scope,
          actorId: "actor_local_user",
          expiresAt: new Date(
            issuedAt + 10_000 + VOICE_PI_RELAY_PROOF_TTL_MS,
          ).toISOString(),
        },
      });
      expect(result.commandId).toMatch(/^managed_voice_[a-f0-9]{48}$/u);
      expect(result.proof).toMatch(/^[A-Za-z0-9_-]{43}$/u);
      expect(captured).toHaveLength(1);
      expect(retry).toEqual(result);
      yield* TestClock.adjust("31 seconds");
      expect(yield* service.prepareManagedTurn(parameters)).toEqual(result);
      expect(yield* Ref.get(writes)).toHaveLength(1);
      expect(
        (yield* service
          .confirmManagedTurn({
            ...parameters,
            confirmation: {
              action: "turn.send",
              commandId: result.commandId,
              inputDigest: result.inputDigest,
              proof: result.proof,
              sessionId: parameters.sessionId,
            },
          })
          .pipe(Effect.flip)).message,
      ).toContain("preview has expired");
      expect(retry.commandId).toBe(result.commandId);
      expect(retry.expiresAt).toBe(result.expiresAt);
      expect(result.turnSendSupported).toBe(false);
    }),
);

it.effect(
  "accepts a first managed ask after 31 seconds on the same current context",
  () =>
    Effect.gen(function* () {
      const { context, parameters, service, writes } = yield* fixture;
      yield* TestClock.adjust("31 seconds");
      const result = yield* service.prepareManagedTurn(parameters);
      expect(context).not.toHaveProperty("expiresAt");
      expect(context.scope).not.toHaveProperty("expiresAt");

      expect(result.expiresAt).toBe(
        new Date(
          (yield* Clock.currentTimeMillis) + VOICE_PI_RELAY_PROOF_TTL_MS,
        ).toISOString(),
      );
      expect(yield* Ref.get(writes)).toHaveLength(1);
      expect(yield* service.prepareManagedTurn(parameters)).toEqual(result);
    }),
);

it.effect(
  "rejects missing, mismatched, malformed and evicted context before storage",
  () =>
    Effect.gen(function* () {
      const { parameters, service, writes } = yield* fixture;
      yield* Effect.forEach(
        [
          { scopeId: "voice_scope_unknown" },
          { systemPromptSha256: `sha256:${"0".repeat(64)}` },
          { utterance: "" },
          { toolCallId: "invalid call id" },
        ],
        (change) =>
          Effect.gen(function* () {
            const error = yield* service
              .prepareManagedTurn({ ...parameters, ...change })
              .pipe(Effect.flip);
            expect(error.code).toBe("storage_conflict");
          }),
      );
      const fresh = yield* service.showContext;
      yield* Effect.forEach([1, 2, 3, 4], () => service.showContext);
      expect(
        (yield* service
          .prepareManagedTurn({
            ...parameters,
            scopeId: fresh.scope.id,
            systemPromptSha256: fresh.systemPromptSha256,
          })
          .pipe(Effect.flip)).code,
      ).toBe("storage_conflict");
      expect(
        (yield* service
          .confirmManagedTurn({
            ...parameters,
            confirmation: {
              action: "turn.send",
              commandId: "managed_voice_test",
              inputDigest: "a".repeat(64),
              proof: "a".repeat(43),
              sessionId: parameters.sessionId,
            },
          })
          .pipe(Effect.flip)).code,
      ).toBe("storage_conflict");
      expect(yield* Ref.get(writes)).toEqual([]);
    }),
);

it.effect("binds exact managed input and rejects unknown confirmations", () =>
  Effect.gen(function* () {
    const { parameters, service, writes } = yield* fixture;
    const preview = yield* service.prepareManagedTurn(parameters);
    const confirmation = {
      action: "turn.send" as const,
      commandId: preview.commandId,
      inputDigest: preview.inputDigest,
      proof: preview.proof,
      sessionId: parameters.sessionId,
    };
    yield* Effect.forEach(
      [
        { utterance: `${parameters.utterance} ` },
        { projectId: "project_other" },
        { sessionId: "session_other" },
        { expectedSessionRevision: "5" },
      ],
      (change) =>
        Effect.gen(function* () {
          expect(
            (yield* service
              .prepareManagedTurn({ ...parameters, ...change })
              .pipe(Effect.flip)).code,
          ).toBe("storage_conflict");
          expect(
            (yield* service
              .confirmManagedTurn({ ...parameters, ...change, confirmation })
              .pipe(Effect.flip)).code,
          ).toBe("storage_conflict");
        }),
    );
    expect(
      (yield* service
        .confirmManagedTurn({
          ...parameters,
          confirmation,
          toolCallId: "call_unknown",
        })
        .pipe(Effect.flip)).code,
    ).toBe("storage_conflict");
    expect(yield* Ref.get(writes)).toHaveLength(1);
  }),
);

it.effect(
  "keeps failed previews sticky without renewing proof or deadline",
  () =>
    Effect.gen(function* () {
      const { failPreview, parameters, service, writes } = yield* fixture;
      yield* Ref.set(failPreview, true);
      const error = yield* service
        .prepareManagedTurn(parameters)
        .pipe(Effect.flip);
      yield* Ref.set(failPreview, false);
      yield* TestClock.adjust("31 seconds");
      expect(
        yield* service.prepareManagedTurn(parameters).pipe(Effect.flip),
      ).toEqual(error);
      expect(yield* Ref.get(writes)).toHaveLength(1);
    }),
);

it.effect("shares one call budget between managed and legacy calls", () =>
  Effect.gen(function* () {
    const { parameters, service, writes } = yield* fixture;
    yield* service.callTool({
      call: {
        args: { action: "status" },
        toolCallId: "legacy_status",
        toolName: "maia",
      },
      scopeId: parameters.scopeId,
    });
    yield* Effect.forEach(
      Array.from(
        { length: MAX_VOICE_ORCHESTRATOR_TOOL_CALLS - 1 },
        (_, index) => index,
      ),
      (index) =>
        service.prepareManagedTurn({
          ...parameters,
          toolCallId: `managed_${String(index)}`,
        }),
    );
    expect(
      (yield* service.prepareManagedTurn(parameters).pipe(Effect.flip)).code,
    ).toBe("saturated");
    expect(
      (yield* service.callTool({
        call: {
          args: { action: "status" },
          toolCallId: "legacy_overflow",
          toolName: "maia",
        },
        scopeId: parameters.scopeId,
      })).modelResult,
    ).toMatchObject({ error: { code: "capacity_exceeded" } });
    expect(yield* Ref.get(writes)).toHaveLength(
      MAX_VOICE_ORCHESTRATOR_TOOL_CALLS - 1,
    );
  }),
);

it.effect(
  "rejects changed Workspace identity and revisions before storage",
  () =>
    Effect.gen(function* () {
      const { current, parameters, service, writes } = yield* fixture;
      yield* Effect.forEach(
        [
          {
            ...projection,
            workspace: { ...projection.workspace, id: "workspace_other" },
          },
          {
            ...projection,
            workspace: { ...projection.workspace, revision: "2" },
          },
          {
            ...projection,
            context: { ...projection.context, contextRevision: "2" },
          },
        ],
        (change) =>
          Effect.gen(function* () {
            yield* Ref.set(current, change);
            expect(
              (yield* service
                .confirmManagedTurn({
                  ...parameters,
                  confirmation: {
                    action: "turn.send",
                    commandId: "managed_voice_test",
                    inputDigest: "a".repeat(64),
                    proof: "a".repeat(43),
                    sessionId: parameters.sessionId,
                  },
                })
                .pipe(Effect.flip)).code,
            ).toBe("storage_conflict");
            expect(
              (yield* service.prepareManagedTurn(parameters).pipe(Effect.flip))
                .code,
            ).toBe("storage_conflict");
          }),
      );
      expect(yield* Ref.get(writes)).toEqual([]);
    }),
);
