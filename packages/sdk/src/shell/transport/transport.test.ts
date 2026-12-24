import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Deferred, Effect } from "effect";

import { createLocalNodeClient } from "../../client/index.js";
import { classifyClientError, MaiaClientError } from "../../request/index.js";
import { statusResponse } from "../../testing/node-status.js";
import {
  createShellTransport,
  shellBridgePolicy,
  type ShellInvoke,
} from "../index.js";

type Call = {
  readonly command: "node_cancel" | "node_request";
  readonly parameters: Record<string, unknown>;
};

/** A stand-in for the host's `invoke`: records each call and answers it with `answer`. */
const standIn = (answer: (call: Call) => Promise<unknown>) => {
  const calls: Call[] = [];
  const invoke: ShellInvoke = (
    command: Call["command"],
    parameters: Call["parameters"],
  ) => {
    const call = { command, parameters };
    calls.push(call);
    return answer(call);
  };
  return { calls, invoke };
};

/** The host's ID source: `renderer_1`, `renderer_2`, and so on. */
const numbered = () => {
  let next = 0;
  return (prefix: "renderer") => `${prefix}_${String((next += 1))}`;
};

/** The shell's typed refusal, as the webview rejects with it. */
const refusal = (reason: string): Promise<never> =>
  Effect.runPromise(Effect.fail({ reason }));

const ENVELOPE = {
  kind: "request",
  messageId: "request_shell",
  payload: { method: "node.status", parameters: {} },
  protocolVersion: MAIA_PROTOCOL_VERSION,
} as const;

const response = (correlationId: string, payload: unknown) => ({
  correlationId,
  kind: "response",
  messageId: "response_shell",
  payload,
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

const answered = response(ENVELOPE.messageId, {
  ok: true,
  result: { accepted: true },
});

const legacyStatusError = {
  kind: "response",
  messageId: "response_shell",
  payload: {
    error: {
      code: "frame_invalid",
      message: "The Node API request does not match the protocol schema.",
      retryable: false,
    },
    ok: false,
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
};

void test("detailed status falls back after older native bridges refuse the option", async (t) => {
  await t.test("native frame rejection", async () => {
    await verifyLegacyStatus(() => refusal("request_denied"));
  });
  await t.test("forwarded uncorrelated frame rejection", async () => {
    await verifyLegacyStatus(() => Promise.resolve(legacyStatusError));
  });
});

const verifyLegacyStatus = async (rejectDetailed: () => Promise<unknown>) => {
  let requests = 0;
  const legacy = statusResponse(ENVELOPE.messageId);
  const { calls, invoke } = standIn(() =>
    requests++ === 0 ? rejectDetailed() : Promise.resolve(legacy),
  );
  const client = createLocalNodeClient(
    createShellTransport(invoke, { newId: numbered() }),
  );
  assert.deepEqual(
    await client.status({ hostHealth: true, messageId: ENVELOPE.messageId }),
    legacy.payload.result,
  );
  assert.deepEqual(
    calls.map(({ parameters }) => parameters.envelope),
    [
      {
        ...ENVELOPE,
        payload: { method: "node.status", parameters: { hostHealth: true } },
      },
      ENVELOPE,
    ],
  );
};

/** The error a request rejected with. */
const failure = async (request: Promise<unknown>): Promise<MaiaClientError> => {
  const error: unknown = await request.then(
    () => "resolved",
    (error_: unknown) => error_,
  );
  assert.ok(error instanceof MaiaClientError, String(error));
  return error;
};

void test("detailed status never falls back after a mismatched response", async () => {
  const { calls, invoke } = standIn(() =>
    Promise.resolve(statusResponse("request_unrelated", true)),
  );
  const client = createLocalNodeClient(
    createShellTransport(invoke, { newId: numbered() }),
  );
  const error = await failure(
    client.status({ hostHealth: true, messageId: ENVELOPE.messageId }),
  );
  assert.equal(error.code, "outcome_unknown");
  assert.equal(calls.length, 1);
});

void test("a request goes to node_request with its operation's deadline, the host's ID and no target, and its answer comes back", async () => {
  const { calls, invoke } = standIn(() => Promise.resolve(answered));
  const transport = createShellTransport(invoke, { newId: numbered() });
  assert.deepEqual(await transport.request(ENVELOPE), answered);
  assert.deepEqual(calls, [
    {
      command: "node_request",
      parameters: {
        deadlineMs: 5000,
        envelope: ENVELOPE,
        requestId: "renderer_1",
      },
    },
  ]);
});

/** The deadline the shell gets for a request of `method`. */
const deadlineFor = async (method: string): Promise<unknown> => {
  const { calls, invoke } = standIn(() => Promise.resolve(answered));
  await createShellTransport(invoke, { newId: numbered() }).request({
    ...ENVELOPE,
    payload: { method, parameters: {} },
  });
  return calls[0]?.parameters.deadlineMs;
};

void test("a read gets the deadline of its operation, so a slow history read is not cut at 5 s", async () => {
  assert.equal(await deadlineFor("node.status"), 5000);
  assert.equal(await deadlineFor("session.search"), 5000);
  assert.equal(await deadlineFor("session.history.read"), 15_000);
});

void test("a write gets the shell's longest deadline, so a slow send is not reported as unsent", async () => {
  assert.equal(await deadlineFor("turn.send"), 30_000);
  assert.equal(await deadlineFor("session.create"), 30_000);
});

void test("no request asks for more than the shells allow", async () => {
  // The iOS shell clamps a deadline to 30 s and the Desktop refuses a longer one.
  assert.equal(await deadlineFor("connection.usage.show"), 30_000);
  assert.equal(await deadlineFor("harness.update.confirm"), 30_000);
  assert.equal(await deadlineFor("node.snapshot.create"), 30_000);
});

void test("the SDK client reads the Node's refusal through the shell transport", async () => {
  const { invoke } = standIn(() =>
    Promise.resolve(
      response("request_shell_refused", {
        error: {
          code: "resource_not_found",
          message: "No such terminal.",
          retryable: false,
        },
        ok: false,
      }),
    ),
  );
  const error = await failure(
    createLocalNodeClient(
      createShellTransport(invoke, { newId: numbered() }),
    ).showTerminal(
      { terminalId: "terminal_01" },
      { messageId: "request_shell_refused" },
    ),
  );
  assert.equal(error.code, "remote_error");
  assert.equal(error.remoteError?.code, "resource_not_found");
});

void test("a host headroom refusal through the shell transport stays the Node's refusal, its host and resource in fields", async () => {
  const hostRefusal = {
    code: "saturated",
    message: "Host disk headroom refused.",
    resource: "disk",
    retryable: true,
    saturation: "host",
  };
  const { invoke } = standIn(() =>
    Promise.resolve(
      response("request_shell_host", { error: hostRefusal, ok: false }),
    ),
  );
  const error = await failure(
    createLocalNodeClient(
      createShellTransport(invoke, { newId: numbered() }),
    ).showTerminal(
      { terminalId: "terminal_01" },
      { messageId: "request_shell_host" },
    ),
  );
  assert.equal(error.code, "saturated");
  assert.deepEqual(error.remoteError, hostRefusal);
});

void test("a request over the byte bound is refused before any native call", async () => {
  const { calls, invoke } = standIn(() => Promise.resolve(answered));
  const error = await failure(
    createShellTransport(invoke, { newId: numbered() }).request({
      ...ENVELOPE,
      payload: "x".repeat(shellBridgePolicy.maximumRequestBytes),
    }),
  );
  assert.equal(error.code, "invalid_request");
  assert.equal(error.message, "The shell request exceeds its byte bound.");
  assert.equal(shellBridgePolicy.maximumRequestBytes, 512 * 1024);
  assert.deepEqual(calls, []);
});

void test("a request cancelled before dispatch never reaches the shell", async () => {
  const { calls, invoke } = standIn(() => Promise.resolve(answered));
  const controller = new AbortController();
  controller.abort();
  const error = await failure(
    createShellTransport(invoke, { newId: numbered() }).request(ENVELOPE, {
      signal: controller.signal,
    }),
  );
  assert.equal(error.code, "cancelled");
  assert.equal(
    error.message,
    "The shell request was cancelled before dispatch.",
  );
  assert.deepEqual(calls, []);
});

const REFUSALS = [
  [
    "cancelled_before_dispatch",
    "cancelled",
    "The shell request was cancelled before dispatch.",
  ],
  [
    "confirmation_declined",
    "cancelled",
    "The request was declined in the native confirmation; nothing was sent.",
  ],
  [
    "confirmation_unavailable",
    "saturated",
    "A native confirmation is unavailable or already open; nothing was sent.",
  ],
  [
    "credential_invalid",
    "invalid_request",
    "The shell request credentials are unavailable or rejected.",
  ],
  [
    "deadline_before_dispatch",
    "deadline_exceeded",
    "The shell request deadline expired before dispatch.",
  ],
  [
    "node_connecting",
    "transport_failure",
    "The remote Node is still connecting; nothing was sent.",
  ],
  [
    "node_unreachable",
    "transport_failure",
    "The remote Node is unreachable; nothing was sent.",
  ],
  [
    "outcome_unknown",
    "outcome_unknown",
    "The shell request outcome is unknown.",
  ],
  [
    "request_denied",
    "invalid_request",
    "The shell request was denied before dispatch.",
  ],
  ["saturated", "saturated", "The shell request bridge is saturated."],
] as const;

REFUSALS.forEach(([reason, code, message]) => {
  void test(`the shell's ${reason} refusal reads as ${code}`, async () => {
    const native = { reason };
    const { invoke } = standIn(() => Effect.runPromise(Effect.fail(native)));
    const error = await failure(
      createShellTransport(invoke, { newId: numbered() }).request(ENVELOPE),
    );
    assert.equal(error.code, code);
    assert.equal(error.message, message);
    assert.equal(error.cause, native);
  });
});

/** What a mutation the shell stopped before dispatch classifies as (D-449 for the remote Node reasons). */
const MUTATION_STOPPED = [
  ["cancelled_before_dispatch", "cancelled"],
  ["deadline_before_dispatch", "offline"],
  ["credential_invalid", "denied"],
  ["node_connecting", "offline"],
  ["node_unreachable", "offline"],
] as const;

MUTATION_STOPPED.forEach(([reason, kind]) => {
  void test(`a mutation the shell refuses with ${reason} is ${kind}, never an unknown outcome`, async () => {
    const { invoke } = standIn(() => refusal(reason));
    const error = await failure(
      createLocalNodeClient(
        createShellTransport(invoke, { newId: numbered() }),
      ).respondToInteraction(
        {
          answer: { kind: "text", value: "Target main." },
          commandId: "command_answer",
          expectedRevision: "1",
          interactionId: "interaction_01",
        },
        { messageId: "request_shell_mutation" },
      ),
    );
    assert.deepEqual(
      classifyClientError(error, {
        mutation: true,
        operationId: "interaction.respond",
      }),
      {
        _tag: "MaiaError",
        code: reason,
        kind,
        operationId: "interaction.respond",
        retryable: kind !== "denied",
      },
    );
  });
});

void test("a rejection without a reason the shell declares reads as a transport failure", async () => {
  const { invoke } = standIn(() => refusal("not_a_declared_reason"));
  const error = await failure(
    createShellTransport(invoke, { newId: numbered() }).request(ENVELOPE),
  );
  assert.equal(error.code, "transport_failure");
  assert.equal(error.message, "The shell request transport failed.");
});

void test("an answer to another request reads as an unknown outcome", async () => {
  const { invoke } = standIn(() =>
    Promise.resolve(response("request_other", { ok: true, result: {} })),
  );
  const error = await failure(
    createShellTransport(invoke, { newId: numbered() }).request(ENVELOPE),
  );
  assert.equal(error.code, "outcome_unknown");
  assert.equal(
    error.message,
    "The shell response was invalid after native dispatch.",
  );
});

void test("an abort after dispatch asks the shell to cancel the same request once, and a malformed answer reads as an unknown outcome", async () => {
  const dispatched = Effect.runSync(Deferred.make<boolean>());
  const cancelled = Effect.runSync(Deferred.make<boolean>());
  const answer = Effect.runSync(Deferred.make<unknown>());
  const { calls, invoke } = standIn(({ command }) =>
    Effect.runPromise(
      command === "node_cancel"
        ? Effect.as(Deferred.succeed(cancelled, true), false)
        : Effect.andThen(
            Deferred.succeed(dispatched, true),
            Deferred.await(answer),
          ),
    ),
  );
  const controller = new AbortController();
  const request = failure(
    createShellTransport(invoke, { newId: numbered() }).request(ENVELOPE, {
      signal: controller.signal,
    }),
  );
  await Effect.runPromise(Deferred.await(dispatched));
  controller.abort();
  await Effect.runPromise(Deferred.await(cancelled));
  await Effect.runPromise(
    Deferred.succeed(
      answer,
      response(ENVELOPE.messageId, {
        error: {
          code: "resource_not_found",
          message: "Malformed native response.",
          retryable: "not-a-boolean",
        },
        ok: false,
      }),
    ),
  );
  const error = await request;
  assert.equal(error.code, "outcome_unknown");
  controller.signal.dispatchEvent(new Event("abort"));
  await Effect.runPromise(Effect.yieldNow);
  assert.deepEqual(
    calls.map(({ command, parameters }) => [command, parameters.requestId]),
    [
      ["node_request", "renderer_1"],
      ["node_cancel", "renderer_1"],
    ],
  );
});

void test("an abort that lands while the listener is installed cancels instead of dispatching", async () => {
  const { calls, invoke } = standIn(() => Promise.resolve(false));
  const controller = new AbortController();
  const signal = controller.signal;
  const addEventListener = signal.addEventListener.bind(signal);
  Object.defineProperty(signal, "addEventListener", {
    configurable: true,
    value: (...parameters: Parameters<AbortSignal["addEventListener"]>) => {
      addEventListener(...parameters);
      controller.abort();
    },
  });
  const error = await failure(
    createShellTransport(invoke, { newId: numbered() }).request(ENVELOPE, {
      signal,
    }),
  );
  assert.equal(error.code, "cancelled");
  await Effect.runPromise(Effect.yieldNow);
  assert.deepEqual(
    calls.map(({ command }) => command),
    ["node_cancel"],
  );
});

const brokenIds = (): string => {
  throw new RangeError("The ID source is exhausted.");
};

void test("an ID source that throws refuses the request as invalid, and nothing reaches the shell", async () => {
  const { calls, invoke } = standIn(() => Promise.resolve(answered));
  const error = await failure(
    createShellTransport(invoke, { newId: brokenIds }).request(ENVELOPE),
  );
  assert.equal(error.code, "invalid_request");
  assert.equal(error.message, "The shell request could not be named.");
  assert.ok(error.cause instanceof RangeError);
  assert.deepEqual(calls, []);
});

/** Records the listeners a signal gains and loses, and still installs them. */
const watched = (signal: AbortSignal) => {
  const added: unknown[] = [];
  const removed: unknown[] = [];
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  Object.defineProperty(signal, "addEventListener", {
    configurable: true,
    value: (...parameters: Parameters<AbortSignal["addEventListener"]>) => {
      added.push(parameters[1]);
      add(...parameters);
    },
  });
  Object.defineProperty(signal, "removeEventListener", {
    configurable: true,
    value: (...parameters: Parameters<AbortSignal["removeEventListener"]>) => {
      removed.push(parameters[1]);
      remove(...parameters);
    },
  });
  return { added, removed };
};

void test("a request that finished leaves no abort listener, so a later abort sends no node_cancel", async () => {
  const { calls, invoke } = standIn(() => Promise.resolve(answered));
  const controller = new AbortController();
  const listeners = watched(controller.signal);
  const transport = createShellTransport(invoke, { newId: numbered() });
  assert.deepEqual(
    await transport.request(ENVELOPE, { signal: controller.signal }),
    answered,
  );
  assert.equal(listeners.added.length, 1);
  assert.deepEqual(listeners.removed, listeners.added);
  assert.equal(listeners.removed[0], listeners.added[0]);
  controller.abort();
  await Effect.runPromise(Effect.yieldNow);
  assert.deepEqual(
    calls.map(({ command }) => command),
    ["node_request"],
  );
});

void test("a transport names its Node only as a registered remote name, and keeps the shell's detail as the cause", async () => {
  const native = {
    detail: "The remote host refused the connection.",
    reason: "node_unreachable",
  };
  const { calls, invoke } = standIn(() =>
    Effect.runPromise(Effect.fail(native)),
  );
  const remote = createShellTransport(invoke, {
    newId: numbered(),
    target: "remote:build",
  });
  const local = createShellTransport(invoke, { newId: numbered() });
  const error = await failure(remote.request(ENVELOPE));
  assert.equal(error.code, "transport_failure");
  assert.equal(error.cause, native);
  const localError = await failure(local.request(ENVELOPE));
  assert.equal(localError.code, "transport_failure");
  assert.deepEqual(
    calls.map(({ parameters }) => parameters.target),
    ["remote:build", undefined],
  );
});
