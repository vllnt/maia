import assert from "node:assert/strict";
import test from "node:test";

import type { Experimental_RealtimeSessionOptions as SessionOptions } from "ai";
import { Deferred, Effect, Exit, Fiber, Ref, Scope } from "effect";

import {
  acknowledgesNodeContext,
  makeRealtimeSdkSession,
  type RealtimeSdkSession,
} from "./realtime-sdk-session.ts";

const greetingConfig = {
  instructions: "Node-owned greeting instructions",
  outputModalities: ["audio" as const],
  tools: [
    {
      description: "Node tool",
      name: "maia",
      parameters: { type: "object" as const },
      type: "function" as const,
    },
  ],
};

void test("Node acknowledgement rejects initial SDK tools and stale instructions", () => {
  assert.equal(
    acknowledgesNodeContext(
      { session: { ...greetingConfig, tools: [] } },
      greetingConfig,
    ),
    false,
  );
  assert.equal(
    acknowledgesNodeContext(
      { session: { ...greetingConfig, instructions: "old" } },
      greetingConfig,
    ),
    false,
  );
  assert.equal(
    acknowledgesNodeContext({ session: greetingConfig }, greetingConfig),
    true,
  );
  assert.equal(acknowledgesNodeContext({}, greetingConfig), false);
});

[false, true].forEach((muted) => {
  void test(`activation greeting waits for latest Node acknowledgement and is once-only (muted=${muted})`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const session = yield* makeRealtimeSdkSession(
          options(() => Effect.void),
        );
        const requests = yield* Ref.make(0);
        // Boundary evidence: no real socket, provider, microphone or playback.
        session.sendEvent = () => {
          // Transport absent in this callback test.
        };
        session.requestResponse = () => {
          Effect.runSync(Ref.update(requests, (count) => count + 1));
        };
        const event = Reflect.get(session, "onEvent") as NonNullable<
          SessionOptions["onEvent"]
        >;
        const ack = (config: unknown) => {
          event({ raw: { session: config }, type: "session-updated" });
        };
        session.sendSessionUpdate({
          config: {
            ...greetingConfig,
            outputModalities: muted ? ["text"] : ["audio"],
          },
          type: "session-update",
        });
        ack({ ...greetingConfig, tools: [] });
        assert.equal(yield* Ref.get(requests), 0);
        session.sendSessionUpdate({
          config: greetingConfig,
          type: "session-update",
        });
        ack(greetingConfig);
        assert.equal(yield* Ref.get(requests), 0);
        ack(greetingConfig);
        assert.equal(yield* Ref.get(requests), muted ? 0 : 1);
        session.sendSessionUpdate({
          config: greetingConfig,
          type: "session-update",
        });
        ack(greetingConfig);
        assert.equal(yield* Ref.get(requests), muted ? 0 : 1);
        session.revoke();
        ack(greetingConfig);
        assert.equal(yield* Ref.get(requests), muted ? 0 : 1);
      }).pipe(Effect.scoped),
    ));
});

// These tests exercise SDK callback boundaries without connecting or owning audio.
const model = {
  modelId: "inert",
  provider: "inert",
  specificationVersion: "v4",
} as SessionOptions["model"];
const inertError = (): void => {
  // Cases without an error assertion do not project errors.
};
const options = (
  onToolCall: () => Effect.Effect<unknown, unknown>,
  onError: () => void = inertError,
) => ({
  api: { token: "data:application/json,%7B%7D" },
  model,
  onError,
  onToolCall,
});

// Invoke the callbacks retained by the SDK, without copying reducer/transport code.
const toolCallback = (session: RealtimeSdkSession) => {
  const callback = Reflect.get(session, "onToolCall");
  assert.ok(callback);
  return callback;
};
const callTool = (session: RealtimeSdkSession) =>
  Effect.tryPromise(() =>
    Promise.resolve(
      toolCallback(session)({
        toolCall: { args: {}, toolCallId: "inert_call", toolName: "maia" },
      }),
    ),
  );
const reportError = (session: RealtimeSdkSession) => {
  const callback = Reflect.get(session, "onError") as NonNullable<
    SessionOptions["onError"]
  >;
  callback(new Error("inert SDK error"));
};

void test("public SDK events expose only counts and revoke late health callbacks", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const session = yield* makeRealtimeSdkSession(
        options(() => Effect.succeed({ secret: "SECRET_RESULT" })),
      );
      const event = Reflect.get(session, "onEvent") as NonNullable<
        SessionOptions["onEvent"]
      >;
      event({
        delta: "SECRET_AUDIO",
        raw: { secret: "SECRET_RAW" },
        type: "audio-delta",
      } as Parameters<typeof event>[0]);
      event({
        transcript: "SECRET_TRANSCRIPT",
        type: "input-transcription-completed",
      } as Parameters<typeof event>[0]);
      event({
        delta: "SECRET_TRANSCRIPT",
        type: "audio-transcript-delta",
      } as Parameters<typeof event>[0]);
      yield* callTool(session);
      const health = session.getHealthSnapshot();
      assert.equal(health.audioEvents, 1);
      assert.equal(health.transcriptionEvents, 2);
      assert.equal(health.toolsReturned, 1);
      assert.ok(!JSON.stringify(health).includes("SECRET"));
      reportError(session);
      assert.equal(session.getHealthSnapshot().status, "error");
      session.revoke();
      const revoked = session.getHealthSnapshot();
      event({ delta: "LATE", type: "audio-delta" } as Parameters<
        typeof event
      >[0]);
      reportError(session);
      assert.equal(session.getHealthSnapshot(), revoked);
    }).pipe(Effect.scoped),
  ));

void test("tool failure is a local failure count, not a Node outcome", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const session = yield* makeRealtimeSdkSession(
        options(() => Effect.fail("SECRET_ERROR")),
      );
      yield* Effect.exit(callTool(session));
      assert.equal(session.getHealthSnapshot().toolsFailed, 1);
      assert.equal(session.getHealthSnapshot().toolsReturned, 0);
    }).pipe(Effect.scoped),
  ));

void test("revocation prevents deferred tool handler construction", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const invoked = yield* Ref.make(false);
      const session = yield* makeRealtimeSdkSession(
        options(() => {
          Effect.runSync(Ref.set(invoked, true));
          return Effect.succeed("unexpected");
        }),
      );
      session.revoke();
      const result = yield* Effect.exit(callTool(session));
      assert.ok(Exit.isFailure(result));
      assert.equal(yield* Ref.get(invoked), false);
    }).pipe(Effect.scoped),
  ));

void test("session disposal waits for the first tool-scope close and suppresses late results", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const toolStarted = yield* Deferred.make<boolean>();
      const releaseTool = yield* Deferred.make<boolean>();
      const finished = yield* Deferred.make<boolean>();
      const outerScope = yield* Scope.make();
      const session = yield* makeRealtimeSdkSession(
        options(() =>
          Deferred.succeed(toolStarted, true).pipe(
            Effect.andThen(Deferred.await(releaseTool)),
            Effect.as("late tool result"),
            Effect.uninterruptible,
            Effect.ensuring(Deferred.succeed(finished, true)),
          ),
        ),
      ).pipe(Scope.provide(outerScope));
      const running = yield* Effect.forkChild(Effect.exit(callTool(session)));
      yield* Deferred.await(toolStarted);
      session.revoke();
      const closeFiber = yield* Effect.forkChild(
        Scope.close(outerScope, Exit.void),
      );
      yield* Effect.yieldNow;
      assert.equal(yield* Deferred.isDone(finished), false);
      assert.equal(closeFiber.pollUnsafe(), undefined);
      yield* Deferred.succeed(releaseTool, true);
      yield* Fiber.join(closeFiber);
      assert.equal(yield* Deferred.isDone(finished), true);
      assert.ok(Exit.isFailure(yield* Fiber.join(running)));
    }).pipe(Effect.scoped),
  ));

void test("old SDK errors and state cannot change the replacement projection", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const errors = yield* Ref.make<readonly string[]>([]);
      const make = (label: string) =>
        makeRealtimeSdkSession(
          options(
            () => Effect.void,
            () => {
              Effect.runSync(
                Ref.update(errors, (values) => [...values, label]),
              );
            },
          ),
        );
      const old = yield* make("A");
      const replacement = yield* make("B");
      assert.notEqual(old, replacement);
      const before = old.getSnapshot();
      const replacementBefore = replacement.getSnapshot();
      old.revoke();
      old.disconnect();
      reportError(old);
      assert.equal(old.getSnapshot(), before);
      assert.equal(replacement.getSnapshot(), replacementBefore);
      assert.deepEqual(yield* Ref.get(errors), []);
      reportError(replacement);
      assert.deepEqual(yield* Ref.get(errors), ["B"]);
    }).pipe(Effect.scoped),
  ));
