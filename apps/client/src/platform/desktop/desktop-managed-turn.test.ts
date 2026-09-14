import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { VOICE_ORCHESTRATOR_TOOL_DEFINITIONS } from "@maiaos/sdk/voice-orchestrator";
import { Effect, Layer } from "effect";

import {
  makeManagedTurnController,
  ManagedTurnService,
  type ManagedTurnState,
} from "../../features/voice/managed-turn-controller.ts";
import { makeManagedVoiceRoute } from "../../features/voice/managed-voice-route.ts";

import {
  makeDesktopManagedTurnAdapter,
  makeDesktopManagedTurnService,
} from "./desktop-managed-turn.ts";
import type { DesktopTerminalInvoke } from "./desktop-terminal.ts";

void test("captured managed voice stages native preview once and waits for trusted confirm", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { requests, service, voice } = fixture();
      const states: ManagedTurnState[] = [];
      const controller = makeManagedTurnController((state) =>
        states.push(state),
      );
      yield* controller.select({
        id: "session_1",
        revision: "1",
        state: "idle",
      });
      const route = makeManagedVoiceRoute(controller, voice);
      const call = {
        args: { action: "ask", utterance: "hello" },
        toolCallId: "voice_1",
        toolName: "maia",
      };
      const layer = Layer.succeed(ManagedTurnService, service);
      const result = yield* route(call).pipe(Effect.provide(layer));
      assert.equal(result.status, "awaiting-confirmation");
      assert.deepEqual(yield* route(call).pipe(Effect.provide(layer)), result);
      assert.equal(
        requests.filter((r) => r.method === "voice.managed-turn.preview")
          .length,
        1,
      );
      assert.equal(
        requests.some((r) => r.method === "voice.managed-turn.confirm"),
        false,
      );
      assert.equal(states.at(-1)?.status, "review");
      assert.doesNotMatch(
        JSON.stringify([result, states]),
        /proof|inputDigest/,
      );
      const preview = requests.find(
        (r) => r.method === "voice.managed-turn.preview",
      );
      assert.equal(preview?.parameters.scopeId, voice.scope.id);
      assert.equal(preview?.parameters.toolCallId, "voice_1");
      assert.equal(
        preview?.parameters.systemPromptSha256,
        voice.systemPromptSha256,
      );
      assert.equal(
        (yield* route({
          ...call,
          args: { action: "ask", utterance: "changed" },
        }).pipe(Effect.provide(layer), Effect.result))._tag,
        "Failure",
      );
      yield* controller.confirm();
      assert.equal(
        requests.filter((r) => r.method === "voice.managed-turn.confirm")
          .length,
        1,
      );
      assert.equal(states.at(-1)?.status, "uncertain");
    }),
  ));

void test("selection A-to-B-to-A fences captured voice before any native preview", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { requests, service, voice } = fixture();
      const controller = makeManagedTurnController(() => {
        /* This fixture inspects transport calls. */
      });
      const selected = { id: "session_1", revision: "1", state: "idle" };
      yield* controller.select(selected);
      const route = makeManagedVoiceRoute(controller, voice);
      yield* controller.select({ ...selected, id: "session_2" });
      yield* controller.select(selected);
      const result = yield* route({
        args: { action: "ask", utterance: "hello" },
        toolCallId: "voice_stale",
        toolName: "maia",
      }).pipe(
        Effect.provide(Layer.succeed(ManagedTurnService, service)),
        Effect.result,
      );
      assert.equal(result._tag, "Failure");
      assert.equal(requests.length, 0);
      yield* controller.confirm();
      assert.equal(requests.length, 0);
    }),
  ));

void test("turn reads use exact retained IDs, allow revision progress, and fail closed on inconsistent Node projections", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        [
          "completed",
          "advanced",
          "wrong-turn",
          "wrong-session",
          "wrong-workspace",
          "malformed",
          "node-snapshot",
        ],
        (variant) =>
          Effect.gen(function* () {
            const { requests, service } = fixture(
              variant === "node-snapshot" ? 3 : Infinity,
              false,
              variant,
            );
            assert.ok(service.show);
            const result = yield* service
              .show({ sessionId: "session_1", turnId: "turn_1" })
              .pipe(Effect.result);
            if (variant === "completed" || variant === "advanced") {
              assert.equal(result._tag, "Success");
              if (result._tag === "Success")
                assert.deepEqual(result.success, {
                  phase: "completed",
                  text: "Actual Node response",
                });
            } else assert.equal(result._tag, "Failure", variant);
            assert.equal(
              requests.some(
                ({ method }) =>
                  method.startsWith("voice.") || method === "turn.send",
              ),
              false,
            );
            requests
              .filter(({ method }) => method === "turn.show")
              .forEach((request) => {
                assert.deepEqual(request.parameters, { turnId: "turn_1" });
              });
          }),
      );
    }),
  ));

void test("managed status reads only its retained voice submission and fences replacement activations", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { requests, service, voice } = fixture();
      let state: ManagedTurnState = { status: "idle", text: "" };
      const controller = makeManagedTurnController((next) => {
        state = next;
      });
      const selected = { id: "session_1", revision: "1", state: "idle" };
      yield* controller.select(selected);
      const route = makeManagedVoiceRoute(controller, voice);
      const status = {
        args: { action: "status" },
        toolCallId: "status_1",
        toolName: "maia",
      };
      const prepareVoice = service.prepareVoice;
      assert.ok(prepareVoice);
      const layer = Layer.succeed(ManagedTurnService, {
        ...service,
        prepareVoice: (input) =>
          prepareVoice(input).pipe(
            Effect.map((prepared) => ({
              ...prepared,
              confirm: () =>
                Effect.succeed({ receiptId: "receipt_1", turnId: "turn_1" }),
            })),
          ),
      });
      const empty = yield* route(status).pipe(Effect.provide(layer));
      assert.match(JSON.stringify(empty), /no-managed-turn/);
      assert.equal(requests.length, 0);
      yield* route({
        ...status,
        args: { action: "ask", utterance: "hello" },
        toolCallId: "ask_1",
      }).pipe(Effect.provide(layer));
      yield* controller.confirm();
      const result = yield* route(status).pipe(Effect.provide(layer));
      assert.match(JSON.stringify(result), /Actual Node response/);
      assert.doesNotMatch(
        JSON.stringify(result),
        /proof|inputDigest|node.status/,
      );
      assert.equal(state.result?.phase, "completed");
      const failed = Layer.succeed(ManagedTurnService, {
        ...service,
        show: () => Effect.fail("private failure"),
      });
      assert.match(
        JSON.stringify(yield* route(status).pipe(Effect.provide(failed))),
        /unknown/,
      );
      assert.equal(state.submission?.receiptId, "receipt_1");
      assert.equal(state.resultRead, "unknown");
      const large = Layer.succeed(ManagedTurnService, {
        ...service,
        show: () =>
          Effect.succeed({
            phase: "completed" as const,
            text: "🙂".repeat(2000),
          }),
      });
      const bounded = yield* route(status).pipe(Effect.provide(large));
      assert.match(JSON.stringify(bounded), /"truncated":true/);
      assert.ok(
        new TextEncoder().encode(JSON.stringify(bounded)).byteLength < 4096,
      );
      const replacement = makeManagedVoiceRoute(controller, voice);
      const before = requests.length;
      assert.match(
        JSON.stringify(yield* replacement(status).pipe(Effect.provide(layer))),
        /no-managed-turn/,
      );
      yield* controller.select({ ...selected, id: "session_other" });
      yield* controller.select(selected);
      assert.equal(
        (yield* route(status).pipe(Effect.provide(layer), Effect.result))._tag,
        "Failure",
      );
      controller.dispose();
      assert.equal(
        (yield* replacement(status).pipe(Effect.provide(layer), Effect.result))
          ._tag,
        "Failure",
      );
      assert.equal(requests.length, before);
    }),
  ));

type AdapterArguments = Parameters<typeof makeDesktopManagedTurnAdapter>;
const at = "2026-08-09T20:00:00.000Z";
const context = {
  contextRevision: "1",
  schemaVersion: 1 as const,
  systemPromptInput: {
    contextRevision: "1",
    focus: { projectId: "project_1", repositoryId: "repository_1" },
    members: [
      {
        projectId: "project_1",
        projectRevision: "1",
        repositoryId: "repository_1",
        repositoryRevision: "1",
      },
    ],
    schemaVersion: 1 as const,
    workspaceId: "workspace_1",
    workspaceRevision: "1",
  },
  updatedAt: at,
  workspaceId: "workspace_1",
  workspaceRevision: "1",
};
const fixture = (
  changedAt = Infinity,
  rejectPreview = false,
  readVariant = "completed",
) => {
  let count = 0;
  let ids = 0;
  const requests: { method: string; parameters: Record<string, unknown> }[] =
    [];
  const invoke: DesktopTerminalInvoke = <T>(
    _command: string,
    arguments_: Record<string, unknown>,
  ) => {
    const envelope = arguments_.envelope as {
      messageId: string;
      payload: (typeof requests)[number];
    };
    requests.push(envelope.payload);
    const { method, parameters } = envelope.payload;
    if (method === "voice.managed-turn.preview" && rejectPreview)
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${requests.length}`,
        payload: {
          error: {
            code: "conflict",
            message: "Captured scope expired or digest mismatched.",
            retryable: false,
          },
          ok: false,
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      } as T);
    if (method === "voice.managed-turn.confirm")
      return Promise.reject(
        Object.assign(new Error("Native outcome unknown"), {
          reason: "outcome_unknown",
        }),
      );
    const result = (() => {
      switch (method) {
        case "voice.orchestrator.context.show":
          return voice;
        case "workspace.context.show":
          return {
            context: {
              ...context,
              contextRevision: ++count >= changedAt ? "2" : "1",
            },
            method,
            workspace: {
              createdAt: at,
              id: "workspace_1",
              kind: "local-main",
              name: "main",
              projectId: "project_1",
              revision: "1",
              schemaVersion: 1,
              state: "ready",
              updatedAt: at,
            },
          };
        case "receipt.get": {
          const receipt = {
            actorId:
              readVariant === "actor" ? "actor_other" : "actor_local_user",
            aggregateRevision: "1",
            commandId:
              readVariant === "command" ? "other" : parameters.commandId,
            createdAt: at,
            eventCursor: "1",
            method: readVariant === "method" ? "turn.interrupt" : "turn.send",
            receiptId: "receipt_1",
            schemaVersion: 1,
            state: "succeeded",
            target: { id: "turn_1", type: "turn" },
            updatedAt: at,
          };
          return {
            method,
            receipt,
            result: {
              delivery: "new",
              method: "turn.send",
              receipt,
              turn: {
                createdAt: at,
                id: "turn_1",
                input: {
                  text: readVariant === "text" ? "other" : "hello",
                  type: "text",
                },
                revision: "1",
                schemaVersion: 1,
                sessionId: readVariant === "session" ? "other" : "session_1",
                sessionRevision: "2",
                state: "queued",
                updatedAt: at,
                ...(readVariant === "malformed" ? { unexpected: true } : {}),
              },
            },
          };
        }
        case "turn.show":
          return {
            method,
            turn: {
              createdAt: at,
              id: readVariant === "wrong-turn" ? "turn_other" : "turn_1",
              input: { text: "hello", type: "text" },
              responseText: "Actual Node response",
              revision: "4",
              schemaVersion: 1,
              sessionId:
                readVariant === "wrong-session" ? "session_other" : "session_1",
              sessionRevision: "3",
              state: "completed",
              updatedAt: at,
              ...(readVariant === "malformed" ? { unexpected: "private" } : {}),
            },
          };
        case "session.show":
          return {
            method,
            session: {
              createdAt: at,
              id: "session_1",
              projectId: "project_1",
              revision: readVariant === "advanced" ? "3" : "1",
              schemaVersion: 4,
              state: "idle",
              updatedAt: at,
              workspaceId:
                readVariant === "wrong-workspace"
                  ? "workspace_other"
                  : "workspace_1",
              workspaceRevision: "1",
            },
          };
        default:
          return {
            commandId:
              parameters.toolCallId === "id_1"
                ? "command_1"
                : `command_${String(parameters.toolCallId)}`,
            contextRevision: "1",
            expectedSessionRevision: "1",
            expiresAt: at,
            inputDigest: "a".repeat(64),
            kind: "confirmation-required",
            method,
            projectId: "project_1",
            proof: "b".repeat(43),
            releaseQualified: false,
            schemaVersion: "maia.voice-managed-turn/v1",
            sessionId: "session_1",
            target: "pi-managed",
            turnInput: parameters.utterance,
            voiceSessionId: "scope_1",
            workspaceId: "workspace_1",
            workspaceRevision: "1",
          };
      }
    })();
    return Promise.resolve({
      correlationId: envelope.messageId,
      kind: "response",
      messageId: `response_${requests.length}`,
      payload: { ok: true, result },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    } as T);
  };
  const voice: AdapterArguments[2] = {
    method: "voice.orchestrator.context.show",
    releaseQualified: false,
    schemaVersion: "maia.voice-orchestrator-context/v1",
    scope: {
      contextRevision: "1",
      id: "scope_1",
      workspaceId: "workspace_1",
      workspaceRevision: "1",
    },
    systemPrompt: "Authoritative Maia Node voice prompt.",
    systemPromptSha256: `sha256:${"a".repeat(64)}`,
    systemPromptVersion: 1,
    tools: VOICE_ORCHESTRATOR_TOOL_DEFINITIONS,
  };
  return {
    adapter: makeDesktopManagedTurnAdapter(
      invoke,
      { context },
      voice,
      { revision: "1", sessionId: "session_1" },
      () => `id_${++ids}`,
    ),
    requests,
    service: makeDesktopManagedTurnService(invoke, { context }),
    voice,
  };
};

void test("managed preview binds exact parameters and stored proof; uncertain confirmation never retries", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { adapter, requests } = fixture();
      const pending = yield* adapter.prepare("hello");
      assert.equal(Object.isFrozen(pending), true);
      assert.deepEqual(
        requests.find(({ method }) => method === "voice.managed-turn.preview")
          ?.parameters,
        {
          expectedSessionRevision: "1",
          projectId: "project_1",
          scopeId: "scope_1",
          sessionId: "session_1",
          systemPromptSha256: `sha256:${"a".repeat(64)}`,
          toolCallId: "id_1",
          utterance: "hello",
        },
      );
      assert.equal(
        (yield* Effect.exit(adapter.confirm(pending)))._tag,
        "Failure",
      );
      assert.equal(
        (yield* Effect.exit(adapter.confirm(pending)))._tag,
        "Failure",
      );
      const confirmations = requests.filter(
        ({ method }) => method === "voice.managed-turn.confirm",
      );
      assert.equal(confirmations.length, 1);
      assert.deepEqual(confirmations[0]?.parameters.confirmation, {
        action: "turn.send",
        commandId: "command_1",
        inputDigest: "a".repeat(64),
        proof: "b".repeat(43),
        sessionId: "session_1",
      });
    }),
  ));

void test("context switches before and after preview invalidate preparation without confirmation", () =>
  Effect.runPromise(
    Effect.forEach([1, 2, 3, 4], (changedAt) =>
      Effect.gen(function* () {
        const { adapter, requests } = fixture(changedAt);
        assert.equal(
          (yield* Effect.exit(adapter.prepare("hello")))._tag,
          "Failure",
        );
        assert.equal(
          requests.some(
            ({ method }) => method === "voice.managed-turn.confirm",
          ),
          false,
        );
      }),
    ).pipe(Effect.asVoid),
  ));

void test("lost confirmation heals only via a correlated read-only structured receipt", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        [
          "completed",
          "actor",
          "command",
          "method",
          "session",
          "text",
          "malformed",
        ],
        (variant) =>
          Effect.gen(function* () {
            const { requests, service } = fixture(Infinity, false, variant);
            let state: ManagedTurnState = { status: "idle", text: "" };
            const controller = makeManagedTurnController((next) => {
              state = next;
            });
            const layer = Layer.succeed(ManagedTurnService, service);
            yield* controller.select(selection);
            yield* controller.edit("hello");
            yield* controller.preview().pipe(Effect.provide(layer));
            yield* controller.confirm();
            assert.equal(state.status, "uncertain");
            yield* controller.checkResult().pipe(Effect.provide(layer));
            assert.equal(
              state.status,
              variant === "completed" ? "queued" : "uncertain",
            );
            assert.equal(
              requests.filter((request) => request.method === "receipt.get")
                .length,
              1,
            );
            yield* controller.confirm();
            assert.equal(
              requests.filter(
                (request) => request.method === "voice.managed-turn.confirm",
              ).length,
              1,
            );
            assert.doesNotMatch(JSON.stringify(state), /proof|inputDigest/);
          }),
      );
    }),
  ));

const selection = { id: "session_1", revision: "1", state: "idle" };

void test("voice callbacks preserve captured authority and command identity without context refresh", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { requests, service, voice } = fixture();
      const input = {
        context: voice,
        selection,
        toolCallId: "original_call",
        utterance: "hello",
      };
      assert.ok(service.prepareVoice);
      const first = yield* service.prepareVoice(input);
      const second = yield* service.prepareVoice(input);
      const previews = requests.filter(
        ({ method }) => method === "voice.managed-turn.preview",
      );
      assert.equal(previews.length, 2);
      assert.deepEqual(previews[0]?.parameters, previews[1]?.parameters);
      assert.equal(previews[0]?.parameters.toolCallId, "original_call");
      assert.equal(previews[0]?.parameters.scopeId, voice.scope.id);
      assert.equal(
        previews[0]?.parameters.systemPromptSha256,
        voice.systemPromptSha256,
      );
      assert.equal((yield* Effect.exit(first.confirm()))._tag, "Failure");
      assert.equal((yield* Effect.exit(first.confirm()))._tag, "Failure");
      assert.equal((yield* Effect.exit(second.confirm()))._tag, "Failure");
      const confirmations = requests.filter(
        ({ method }) => method === "voice.managed-turn.confirm",
      );
      assert.equal(confirmations.length, 2);
      assert.deepEqual(
        confirmations[0]?.parameters.confirmation,
        confirmations[1]?.parameters.confirmation,
      );
      assert.equal(
        requests.filter(
          ({ method }) => method === "voice.orchestrator.context.show",
        ).length,
        0,
      );
    }),
  ));

void test("voice rejects malformed or mismatched captured scope and stale selected revision", () =>
  Effect.runPromise(
    Effect.forEach(
      ["schema", "workspace", "revision", "target"] as const,
      (variant) =>
        Effect.gen(function* () {
          const { requests, service, voice } = fixture();
          assert.ok(service.prepareVoice);
          const captured = structuredClone(voice);
          if (variant === "schema")
            Object.assign(captured, { unexpected: true });
          if (variant === "workspace")
            Object.assign(captured.scope, { workspaceId: "workspace_other" });
          const target = {
            ...selection,
            ...(variant === "revision" ? { revision: "2" } : {}),
            ...(variant === "target" ? { id: "session_other" } : {}),
          };
          assert.equal(
            (yield* Effect.exit(
              service.prepareVoice({
                context: captured,
                selection: target,
                toolCallId: "original_call",
                utterance: "hello",
              }),
            ))._tag,
            "Failure",
          );
          assert.equal(
            requests.some(({ method }) => method.startsWith("voice.")),
            false,
          );
        }),
    ).pipe(Effect.asVoid),
  ));

void test("Node rejection of captured authority never retries or requests fresh voice context", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { requests, service, voice } = fixture(Infinity, true);
      assert.ok(service.prepareVoice);
      assert.equal(
        (yield* Effect.exit(
          service.prepareVoice({
            context: voice,
            selection,
            toolCallId: "original_call",
            utterance: "hello",
          }),
        ))._tag,
        "Failure",
      );
      assert.deepEqual(
        requests
          .filter(({ method }) => method.startsWith("voice."))
          .map(({ method }) => method),
        ["voice.managed-turn.preview"],
      );
    }),
  ));

void test("explicit text preparation still obtains fresh voice context and tool call identity", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { requests, service } = fixture();
      yield* service.prepare(selection, "hello");
      yield* service.prepare(selection, "hello");
      assert.equal(
        requests.filter(
          ({ method }) => method === "voice.orchestrator.context.show",
        ).length,
        2,
      );
      const previews = requests.filter(
        ({ method }) => method === "voice.managed-turn.preview",
      );
      assert.notEqual(
        previews[0]?.parameters.toolCallId,
        previews[1]?.parameters.toolCallId,
      );
    }),
  ));

void test("caller-created pending identity cannot confer confirmation authority", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { adapter, requests } = fixture();
      const pending = yield* adapter.prepare("hello");
      assert.equal(
        (yield* Effect.exit(adapter.confirm({ ...pending })))._tag,
        "Failure",
      );
      assert.equal(
        requests.some(({ method }) => method === "voice.managed-turn.confirm"),
        false,
      );
    }),
  ));
