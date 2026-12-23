import assert from "node:assert/strict";
import test from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  type ProtocolRequestEnvelope,
} from "@maiaos/protocol";
import { Cause, type Duration, Effect, Exit, Fiber, Queue } from "effect";
import { TestClock } from "effect/testing";

import { classifyClientError } from "../../request/index.js";

import { makeNodeApiEffectTransport, makeNodeApiHttpRequest } from "./http.js";
import type { NodeApiEffectCredential } from "./options.js";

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

const ENDPOINT = {
  observationPath: NODE_API_OBSERVATION_PATH,
  operationPath: NODE_API_OPERATION_PATH,
  origin,
  transport: "http-websocket",
} as const;
const TOKEN = Buffer.alloc(32, 17).toString("base64url");

/** The Node's answer to `messageId`, as the loopback listener sends it. */
const answerTo = (messageId: string): Response => {
  const response = new Response(
    JSON.stringify({
      correlationId: messageId,
      kind: "response",
      messageId: "response_held",
      payload: {
        error: { code: "saturated", message: "Busy.", retryable: true },
        ok: false,
      },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    }),
    { headers: new Headers([["content-type", "application/json"]]) },
  );
  Object.defineProperty(response, "url", {
    value: `${origin}${NODE_API_OPERATION_PATH}`,
  });
  return response;
};

/**
 * A fetch that holds every call until the test answers it. Each call puts a
 * function that answers it on `dispatched`, so the test waits on the call.
 */
const queuedFetch = (dispatched: Queue.Queue<() => void>) => {
  const fetch: typeof globalThis.fetch = (_input, init) => {
    const held = Promise.withResolvers<Response>();
    const body = typeof init?.body === "string" ? init.body : "{}";
    const { messageId } = JSON.parse(body) as { readonly messageId: string };
    Queue.offerUnsafe(dispatched, () => {
      held.resolve(answerTo(messageId));
    });
    return held.promise;
  };
  return fetch;
};

const numberedEnvelope = (index: number): ProtocolRequestEnvelope<unknown> => ({
  ...envelope("node.status"),
  messageId: `request_held_${String(index)}`,
});

void test("a request past the in-flight bound is refused as saturated before fetch, and admitted once one finishes", () =>
  Effect.gen(function* () {
    const dispatched = yield* Queue.unbounded<() => void>();
    const transport = makeNodeApiEffectTransport({
      credential: TOKEN,
      endpoint: ENDPOINT,
      fetch: queuedFetch(dispatched),
    });
    const inFlight = yield* Effect.forEach(
      Array.from({ length: 8 }, (_, index) => index),
      (index) => Effect.forkChild(transport.request(numberedEnvelope(index))),
    );
    const answers = yield* Effect.forEach(inFlight, () =>
      Queue.take(dispatched),
    );
    const refused = yield* Effect.flip(transport.request(numberedEnvelope(8)));
    assert.equal(refused.code, "saturated");
    assert.equal(
      refused.message,
      "The Maia Node API transport reached its concurrency limit.",
    );
    assert.equal(
      classifyClientError(refused, { mutation: true }).kind,
      "offline",
    );
    assert.equal(yield* Queue.size(dispatched), 0);
    const [answerFirst] = answers;
    const [first] = inFlight;
    assert.ok(answerFirst !== undefined && first !== undefined);
    answerFirst();
    yield* Fiber.join(first);
    const admitted = yield* Effect.forkChild(
      transport.request(numberedEnvelope(9)),
    );
    (yield* Queue.take(dispatched))();
    const answer: unknown = yield* Fiber.join(admitted);
    assert.deepEqual(
      typeof answer === "object" && answer !== null
        ? Reflect.get(answer, "correlationId")
        : undefined,
      "request_held_9",
    );
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));

void test("a credential that never arrives fails at the deadline before dispatch, so a mutation is offline", () =>
  Effect.gen(function* () {
    const dispatched = yield* Queue.unbounded<() => void>();
    const transport = makeNodeApiEffectTransport({
      credential: Effect.never,
      endpoint: ENDPOINT,
      fetch: queuedFetch(dispatched),
    });
    const fiber = yield* Effect.forkChild(
      Effect.flip(transport.request(numberedEnvelope(0))),
    );
    yield* TestClock.adjust("6 seconds");
    const error = yield* Fiber.join(fiber);
    assert.equal(error.code, "deadline_exceeded");
    assert.equal(
      error.message,
      "The Maia Node API request deadline expired before dispatch.",
    );
    assert.equal(yield* Queue.size(dispatched), 0);
    assert.deepEqual(classifyClientError(error, { mutation: true }), {
      _tag: "MaiaError",
      code: "deadline_exceeded",
      kind: "offline",
      retryable: true,
    });
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));

const LEAKY_CAUSE = "/home/user/.maia/credential is unreadable";

const FAILING_CREDENTIALS: readonly (readonly [
  string,
  NodeApiEffectCredential,
])[] = [
  ["an Effect source", Effect.fail(new Error(LEAKY_CAUSE))],
  ["a Promise source", () => Promise.reject(new Error(LEAKY_CAUSE))],
];

FAILING_CREDENTIALS.forEach(([name, credential]) => {
  void test(`a failing credential from ${name} fails before fetch and keeps the cause out of the message`, () =>
    Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<() => void>();
      const error = yield* Effect.flip(
        makeNodeApiEffectTransport({
          credential,
          endpoint: ENDPOINT,
          fetch: queuedFetch(dispatched),
        }).request(numberedEnvelope(0)),
      );
      assert.equal(error.code, "transport_failure");
      assert.equal(
        error.message,
        "The Maia Node API credential is unavailable.",
      );
      assert.equal(String(error).includes("/home"), false);
      assert.equal(yield* Queue.size(dispatched), 0);
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));
});
