import assert from "node:assert/strict";
import test from "node:test";

import type { SessionAttachFrame } from "@maiaos/protocol";

import { classifyClientError, MaiaClientError } from "../../index.js";
import { INSTANCE_ID } from "../../testing/node-status.js";

import { attachSession, subscribeNodeApiObservations } from "./observation.js";
import {
  attachFrame,
  attachOptions,
  awaitSocket,
  FakeWebSocket,
  observationOptions,
  observationResetFrame,
} from "./testing/websocket-fixture.js";

void test("opens an HTTPS front's observations over TLS", async () => {
  const socket = new FakeWebSocket();
  const at = {
    origin: "https://node.example.com",
    url: "wss://node.example.com/api/v1/observations",
  };
  const iterator = subscribeNodeApiObservations(
    observationOptions(socket, undefined, at),
  )[Symbol.asyncIterator]();
  const first = iterator.next();
  await awaitSocket(socket.listening);
  socket.open();
  await awaitSocket(socket.firstSent);
  socket.emitClose(1000, "done");
  await first;
});

void test("authenticates observations and preserves a terminal frame", async () => {
  const socket = new FakeWebSocket();
  const iterator = subscribeNodeApiObservations(observationOptions(socket))[
    Symbol.asyncIterator
  ]();
  const first = iterator.next();
  await awaitSocket(socket.listening);
  socket.open();
  await awaitSocket(socket.firstSent);
  const subscribe = JSON.parse(socket.sent[0] ?? "") as {
    readonly authentication?: { readonly token?: string };
  };
  assert.equal(typeof subscribe.authentication?.token, "string");
  socket.emitMessage(JSON.stringify(observationResetFrame()));
  socket.emitClose(4409, "cursor_invalid");
  assert.deepEqual(await first, {
    done: false,
    value: observationResetFrame(),
  });
  assert.deepEqual(await iterator.next(), { done: true, value: undefined });
});

/** How each Node close of an observation reads (D-449 for 4401, 4403 and 4503). */
const CLOSES = [
  {
    classified: { code: "authentication_failed", kind: "denied" },
    code: 4401,
    error: "remote_error",
    message: "The Maia Node API observation authentication failed.",
    retryable: false,
  },
  {
    classified: { code: "authorization_failed", kind: "denied" },
    code: 4403,
    error: "remote_error",
    message: "The Maia Node API observation policy was revoked.",
    retryable: false,
  },
  {
    classified: { code: "transport_failure", kind: "offline" },
    code: 4503,
    error: "transport_failure",
    message: "The Maia Node API observation server stopped.",
    retryable: true,
  },
  {
    classified: { code: "invalid_response", kind: "invalid" },
    code: 4409,
    error: "invalid_response",
    message: "The Maia Node API observation requires a fresh snapshot.",
    retryable: false,
  },
  {
    classified: { code: "saturated", kind: "offline" },
    code: 4429,
    error: "saturated",
    message: "The Maia Node API observation consumer was saturated.",
    retryable: true,
  },
] as const;

CLOSES.forEach(({ classified, code, error, message, retryable }) => {
  void test(`an observation the Node closes with ${String(code)} fails as ${classified.kind}`, async () => {
    const socket = new FakeWebSocket();
    const observations = subscribeNodeApiObservations(
      observationOptions(socket),
    );
    const first = observations[Symbol.asyncIterator]().next();
    await awaitSocket(socket.listening);
    socket.open();
    socket.emitClose(code, "closed_by_node");
    const failure: unknown = await first.then(
      () => assert.fail("The observation should fail."),
      (error_: unknown) => error_,
    );
    assert.ok(failure instanceof MaiaClientError);
    assert.equal(failure.code, error);
    assert.equal(failure.message, message);
    assert.deepEqual(classifyClientError(failure, { mutation: false }), {
      _tag: "MaiaError",
      ...classified,
      retryable,
    });
  });
});

void test("fails observations on abnormal close and before pre-aborted open", async () => {
  const socket = new FakeWebSocket();
  const iterator = subscribeNodeApiObservations(observationOptions(socket))[
    Symbol.asyncIterator
  ]();
  const first = iterator.next();
  await awaitSocket(socket.listening);
  socket.open();
  socket.emitClose(1006, "transport_lost");
  await assert.rejects(first, (error: unknown) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
    return true;
  });

  const aborted = new AbortController();
  aborted.abort();
  let opened = false;
  const neverOpened = subscribeNodeApiObservations({
    ...observationOptions(new FakeWebSocket(), aborted.signal),
    webSocketFactory: () => {
      opened = true;
      return new FakeWebSocket();
    },
  })[Symbol.asyncIterator]();
  await assert.rejects(neverOpened.next(), (error: unknown) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "cancelled");
    return true;
  });
  assert.equal(opened, false);
});

void test("attaches to one Session and yields its frames until a terminal resync", async () => {
  const socket = new FakeWebSocket();
  const iterator = attachSession(attachOptions(socket))[Symbol.asyncIterator]();
  const first = iterator.next();
  await awaitSocket(socket.listening);
  socket.open();
  await awaitSocket(socket.firstSent);
  const subscribe = JSON.parse(socket.sent[0] ?? "") as {
    readonly authentication?: { readonly token?: string };
    readonly operationId?: string;
    readonly parameters?: unknown;
  };
  assert.equal(typeof subscribe.authentication?.token, "string");
  assert.equal(subscribe.operationId, "session.attach");
  assert.deepEqual(subscribe.parameters, {
    after: { epoch: INSTANCE_ID, sequence: 4 },
    sessionId: "session_sdk",
  });
  const frames = [
    attachFrame({
      data: { epoch: INSTANCE_ID, mode: "replay", sessionId: "session_sdk" },
      kind: "attached",
      terminal: false,
    }),
    attachFrame({
      data: { openItems: [], sequence: 4 },
      kind: "synchronized",
      terminal: false,
    }),
    attachFrame({
      data: { reason: "backpressure", recovery: "reattach-after-cursor" },
      kind: "resync",
      terminal: true,
    }),
  ];
  frames.forEach((frame) => {
    socket.emitMessage(JSON.stringify(frame));
  });
  socket.emitClose(4429, "backpressure");
  const results: IteratorResult<SessionAttachFrame, undefined>[] = [
    await first,
    await iterator.next(),
    await iterator.next(),
  ];
  assert.deepEqual(
    results.map((result) => result.value),
    frames,
  );
  assert.deepEqual(await iterator.next(), { done: true, value: undefined });
});

void test("keeps an attachment through an item of a kind it does not know, and yields the records it knows", async () => {
  const socket = new FakeWebSocket();
  const iterator = attachSession(attachOptions(socket))[Symbol.asyncIterator]();
  const first = iterator.next();
  await awaitSocket(socket.listening);
  socket.open();
  await awaitSocket(socket.firstSent);
  const known = {
    epoch: INSTANCE_ID,
    recordedAt: "2026-11-26T10:00:00.000Z",
    schemaVersion: "maia.session-stream/v1",
    sequence: 5,
    sessionId: "session_sdk",
    turnId: "turn_sdk",
    type: "turn.started",
  } as const;
  const batch = attachFrame({
    data: { records: [known] },
    kind: "records",
    terminal: false,
  });
  const unknown = {
    ...known,
    item: { kind: "hologram" },
    itemId: "item_6",
    sequence: 6,
    status: "completed",
    type: "item.completed",
  };
  socket.emitMessage(
    JSON.stringify({ ...batch, data: { records: [known, unknown] } }),
  );
  const read = await first;
  assert.deepEqual(read.value, batch);
  await iterator.return?.();
});

void test("rejects an attach frame of another subscription or operation", async () => {
  const socket = new FakeWebSocket();
  const iterator = attachSession(attachOptions(socket))[Symbol.asyncIterator]();
  const first = iterator.next();
  await awaitSocket(socket.listening);
  socket.open();
  socket.emitMessage(JSON.stringify(observationResetFrame()));
  await assert.rejects(first, (error: unknown) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
    return true;
  });
  await awaitSocket(socket.firstClosed);
  assert.equal(socket.closed[0]?.code, 4400);
});

void test("a consumer that falls 256 frames behind fails the stream as saturated and closes 4429, never dropping a frame silently", async () => {
  const socket = new FakeWebSocket();
  const iterator = attachSession(attachOptions(socket))[Symbol.asyncIterator]();
  const first = iterator.next();
  await awaitSocket(socket.listening);
  socket.open();
  const synchronized = JSON.stringify(
    attachFrame({
      data: { openItems: [], sequence: 4 },
      kind: "synchronized",
      terminal: false,
    }),
  );
  socket.emitMessage(synchronized);
  await first;
  Array.from({ length: 257 }).forEach(() => {
    socket.emitMessage(synchronized);
  });
  assert.deepEqual(await awaitSocket(socket.firstClosed), { code: 4429 });
  /** Reads to the end, counting the frames still delivered before it. */
  const read = async (
    count: number,
  ): Promise<{ readonly count: number; readonly error?: unknown }> => {
    const next = await iterator.next().then(
      (result) => result,
      (error: unknown) => ({ error }),
    );
    if ("error" in next) return { count, error: next.error };
    return next.done === true ? { count } : read(count + 1);
  };
  const ended = await read(0);
  assert.ok(ended.error instanceof MaiaClientError);
  assert.equal(ended.error.code, "transport_failure");
  assert.equal(
    ended.error.message,
    "The Maia Node API observation buffer is saturated.",
  );
  assert.ok(ended.count <= 256);
});
