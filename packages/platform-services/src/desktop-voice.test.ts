import assert from "node:assert/strict";
import test from "node:test";

import {
  REALTIME_GATEWAY_URL,
  SingleSessionClientError,
} from "@maiaos/client-core/single-session";
import { Effect } from "effect";

import {
  createDesktopSingleSessionPlatform,
  type DesktopVoiceInvoke,
  makeDesktopRealtimeTokenService,
} from "./desktop-voice.js";

const validSetup = () => ({
  expiresAt: Math.floor(Date.now() / 1000) + 60,
  token: "vcst_0123456789abcdefghijklmnop",
  tools: [],
  url: REALTIME_GATEWAY_URL,
});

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

void test("the Desktop voice adapter returns only validated ephemeral setup", async () => {
  const invokeNative: DesktopVoiceInvoke = <T>(command: string) => {
    assert.equal(command, "voice_realtime_token");
    return Promise.resolve(validSetup() as T);
  };
  const service = makeDesktopRealtimeTokenService(invokeNative);
  assert.deepEqual(await Effect.runPromise(service.issue()), validSetup());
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
