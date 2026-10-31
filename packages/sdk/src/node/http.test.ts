import assert from "node:assert/strict";
import test from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  type ProtocolRequestEnvelope,
} from "@maiaos/protocol";
import { Cause, type Duration, Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { makeNodeApiHttpRequest } from "./http.js";

const origin = "http://127.0.0.1:9";

const COMMAND = { commandId: "command_deadline" };
const PARAMETERS = new Map<string, unknown>([
  [
    "connection.login.start",
    {
      ...COMMAND,
      connectionId: "connection_one",
      expectedRevision: "1",
      flow: "browser",
    },
  ],
  [
    "connection.system.confirm",
    {
      ...COMMAND,
      inputDigest: `sha256:${"a".repeat(64)}`,
      proof: "A".repeat(43),
    },
  ],
  ["connection.system.preview", COMMAND],
  ["connection.usage.show", { connectionId: "connection_one" }],
  ["discovery.sessions.list", { limit: 1, sources: ["codex"] }],
  ["integration.apply.claude-code", { ...COMMAND, planId: "plan_one" }],
  ["integration.apply.codex", { ...COMMAND, planId: "plan_one" }],
  ["integration.plan.claude-code", { integration: "claude-code" }],
  ["integration.plan.codex", { integration: "codex" }],
  ["integration.plan.pi-rpc", { integration: "pi-rpc" }],
  ["session.adopt.confirm", { previewId: `adopt_${"A".repeat(43)}` }],
  [
    "session.adopt.preview",
    {
      ...COMMAND,
      executor: "codex-cli",
      nativeId: "native_one",
      workspaceId: "workspace_one",
    },
  ],
  [
    "session.history.read",
    {
      limit: 1,
      target: { kind: "session", sessionId: "session_one" },
    },
  ],
  [
    "session.resume",
    {
      ...COMMAND,
      expectedRevision: "1",
      sessionId: "session_one",
    },
  ],
]);
const parametersOf = (method: string): unknown => PARAMETERS.get(method) ?? {};

const envelope = (method: string): ProtocolRequestEnvelope<unknown> => ({
  kind: "request",
  messageId: `request_${method.replaceAll(/[^a-z]/gu, "_")}`,
  payload: {
    method,
    parameters: parametersOf(method),
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

/** A fetch the test answers by hand, so the Effect clock alone decides the deadline. */
const heldFetch = () => {
  const answered = Promise.withResolvers<Response>();
  const dispatched = Promise.withResolvers<true>();
  const fetch: typeof globalThis.fetch = (_input, init) => {
    dispatched.resolve(true);
    init?.signal?.addEventListener("abort", () => {
      answered.reject(new Error("aborted"));
    });
    return answered.promise;
  };
  const reply = (messageId: string) => {
    const response = new Response(
      JSON.stringify({
        correlationId: messageId,
        kind: "response",
        messageId: "response_held",
        payload: {
          error: {
            code: "deadline_exceeded",
            message: "The Node's own bound expired.",
            retryable: true,
          },
          ok: false,
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      }),
      { headers: new Headers([["content-type", "application/json"]]) },
    );
    Object.defineProperty(response, "url", {
      value: `${origin}${NODE_API_OPERATION_PATH}`,
    });
    answered.resolve(response);
  };
  return { dispatched: dispatched.promise, fetch, reply };
};

/** Sends one request, moves the clock by `elapsed`, then lets the Node answer. */
const outcomeAfter = (method: string, elapsed: Duration.Input) => {
  const held = heldFetch();
  const request = makeNodeApiHttpRequest({
    credential: Buffer.alloc(32, 17).toString("base64url"),
    endpoint: {
      observationPath: NODE_API_OBSERVATION_PATH,
      operationPath: NODE_API_OPERATION_PATH,
      origin,
      transport: "http-websocket",
    },
    fetch: held.fetch,
  });
  const sent = envelope(method);
  return Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(request(sent));
    const early = yield* Effect.raceFirst(
      Effect.promise(() => held.dispatched).pipe(Effect.as(false as const)),
      Fiber.await(fiber),
    );
    if (early !== false) return early;
    yield* TestClock.adjust(elapsed);
    held.reply(sent.messageId);
    return yield* Effect.exit(Fiber.join(fiber));
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
};

const answerOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(exit)
    ? (exit.value as { readonly payload: unknown }).payload
    : undefined;

const timedOut = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) &&
  (Cause.squash(exit.cause) as { readonly reason?: string }).reason ===
    "outcome_unknown";

const SLOW_METHODS = [
  "connection.detect",
  "connection.login.start",
  "connection.system.confirm",
  "connection.system.preview",
  "discovery.sessions.list",
  "integration.apply.claude-code",
  "integration.apply.codex",
  "integration.plan.claude-code",
  "integration.plan.codex",
  "session.adopt.confirm",
  "session.adopt.preview",
  "session.history.read",
  "session.resume",
];

SLOW_METHODS.forEach((method) => {
  void test(`${method} that outlasts 5 s but not its budget still gets the Node's answer`, async () => {
    const exit = await outcomeAfter(method, "14 seconds");
    assert.deepEqual(answerOf(exit), {
      error: {
        code: "deadline_exceeded",
        message: "The Node's own bound expired.",
        retryable: true,
      },
      ok: false,
    });
  });

  void test(`${method} past its budget fails with an unknown outcome`, async () => {
    assert.ok(timedOut(await outcomeAfter(method, "16 seconds")));
  });
});

void test("a usage refresh outlasts the Node's own 45 s probe deadline", async () => {
  const answered = await outcomeAfter("connection.usage.show", "49 seconds");
  assert.ok(answerOf(answered) !== undefined);
  assert.ok(
    timedOut(await outcomeAfter("connection.usage.show", "51 seconds")),
  );
});

void test("an operation that hashes no binary keeps the 5 s deadline", async () => {
  assert.ok(
    timedOut(await outcomeAfter("integration.plan.pi-rpc", "6 seconds")),
  );
});
