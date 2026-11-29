import assert from "node:assert/strict";
import test from "node:test";

import {
  REALTIME_GATEWAY_URL,
  SingleSessionClientError,
} from "@maiaos/client-core/single-session";
import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import {
  VOICE_ORCHESTRATOR_TOOL_DEFINITIONS,
  type VoiceOrchestratorContextShowResult,
} from "@maiaos/sdk/voice-orchestrator";
import { Effect } from "effect";
import { TestClock } from "effect/testing";

import {
  createDesktopSingleSessionPlatform,
  type DesktopVoiceInvoke,
  makeDesktopRealtimeTokenService,
  makeDesktopSingleSessionPlatform,
} from "./voice.ts";

/** The fixed time, in seconds, at which the tests issue and check every setup. */
/** The fixed time the setups here use: a test that reads the clock must run under `atNow`, whose TestClock starts at it. */
const NOW_SECONDS = 1_800_000_000;

/** Runs `effect` with the clock set to `NOW_SECONDS`, never the wall clock. */
const atNow = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_SECONDS * 1000);
      return yield* effect;
    }).pipe(Effect.provide(TestClock.layer())),
  );

const validSetup = () => ({
  expiresAt: NOW_SECONDS + 60,
  token: "vcst_0123456789abcdefghijklmnop",
  tools: [],
  url: REALTIME_GATEWAY_URL,
});

const orchestratorWorkspaceScope = {
  context: { contextRevision: "1" },
  workspace: { id: "workspace_desktop_01", revision: "1" },
} as WorkspaceScope;

const rejectedNativeInvoke: DesktopVoiceInvoke = () =>
  Promise.reject(
    Object.assign(new Error("must not escape"), {
      reason: "credential_unavailable",
      secret: "must not escape",
    }),
  );

const oversizedNativeInvoke: DesktopVoiceInvoke = <T>() =>
  Promise.resolve({
    ...validSetup(),
    padding: "x".repeat(3 * 1024),
  } as T);

const validNativeInvoke: DesktopVoiceInvoke = <T>() =>
  Promise.resolve(validSetup() as T);

void test("the Desktop voice adapter returns only validated ephemeral setup", async () => {
  const invokeNative: DesktopVoiceInvoke = <T>(command: string) => {
    assert.equal(command, "voice_realtime_token");
    return Promise.resolve(validSetup() as T);
  };
  const service = makeDesktopRealtimeTokenService(invokeNative);
  assert.deepEqual(await atNow(service.issue()), validSetup());
});

void test("the Desktop voice adapter maps native denial without exposing detail", async () => {
  const service = makeDesktopRealtimeTokenService(rejectedNativeInvoke);
  const error = await Effect.runPromise(Effect.flip(service.issue()));
  assert.ok(error instanceof SingleSessionClientError);
  assert.equal(error.reason, "credential_unavailable");
  assert.doesNotMatch(error.message, /must not escape/u);
});

void test("the Desktop voice adapter rejects unbounded native output", async () => {
  const service = makeDesktopRealtimeTokenService(oversizedNativeInvoke);
  const error = await Effect.runPromise(Effect.flip(service.issue()));
  assert.ok(error instanceof SingleSessionClientError);
  assert.equal(error.reason, "bounds_exceeded");
});

void test("the Desktop platform routes orchestrator context through the SDK transport", async () => {
  const context: VoiceOrchestratorContextShowResult = {
    method: "voice.orchestrator.context.show",
    releaseQualified: false,
    schemaVersion: "maia.voice-orchestrator-context/v1",
    scope: {
      contextRevision: "1",
      id: "voice_scope_desktop_01",
      workspaceId: "workspace_desktop_01",
      workspaceRevision: "1",
    },
    systemPrompt: "Maia Node authoritative prompt.",
    systemPromptSha256:
      "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    systemPromptVersion: 1,
    tools: VOICE_ORCHESTRATOR_TOOL_DEFINITIONS,
  };
  const calls: unknown[] = [];
  const nodeInvoke = <T>(
    command: "node_cancel" | "node_request",
    parameters: Record<string, unknown>,
  ): Promise<T> => {
    calls.push({ command, parameters });
    const envelope = parameters.envelope as { readonly messageId: string };
    return Promise.resolve({
      correlationId: envelope.messageId,
      kind: "response",
      messageId: "message_desktop_voice_response_01",
      payload: { ok: true, result: context },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    } as T);
  };
  const platform = makeDesktopSingleSessionPlatform(
    validNativeInvoke,
    nodeInvoke,
  );
  const result = await Effect.runPromise(
    platform.orchestrator.context(orchestratorWorkspaceScope),
  );

  assert.deepEqual(result, context);
  assert.equal(platform.realtimeAvailability, "desktop-local");
  assert.equal(platform.sessionAvailability, "unavailable");
  assert.equal(calls.length, 1);
  assert.equal(Reflect.get(calls[0] as object, "command"), "node_request");
});

void test("the unavailable SingleSessionPlatform fails closed for Workspace and relay services", async () => {
  const platform = createDesktopSingleSessionPlatform();
  assert.equal(platform.realtimeAvailability, "unavailable");
  assert.ok(platform.workspaceContext !== undefined);
  const workspaceError = await Effect.runPromise(
    Effect.flip(platform.workspaceContext.refresh()),
  );
  assert.equal(workspaceError.reason, "unavailable");
  const relayError = await Effect.runPromise(
    Effect.flip(
      platform.piRelay.preview({
        body: "Do not send.",
        commandId: "command_unavailable",
        scope: {} as never,
      }),
    ),
  );
  assert.equal(relayError.reason, "unavailable");
});
