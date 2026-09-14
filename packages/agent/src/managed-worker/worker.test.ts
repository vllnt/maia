import assert from "node:assert/strict";
import test from "node:test";

import type { ManagedPiWorkerEvent } from "./protocol.js";
import { type ManagedPiSession, ManagedPiWorker } from "./worker.js";

const initialize = {
  agentDirectory: "/agent",
  history: [],
  protocolVersion: 1,
  requestId: "initialize-1",
  sessionId: "session-1",
  type: "initialize",
  workingDirectory: "/workspace",
} as const;

void test("initializes, runs one prompt, and replays duplicate terminal output", async () => {
  const events: ManagedPiWorkerEvent[] = [];
  const session: ManagedPiSession = {
    abort: () => Promise.resolve(),
    dispose: () => void events.length,
    messages: [
      { content: [{ text: "Finished", type: "text" }], role: "assistant" },
    ],
    prompt: () => Promise.resolve(),
    sessionId: "worker-session-1",
  };
  const worker = new ManagedPiWorker(
    (event) => {
      events.push(event);
    },
    () => Promise.resolve(session),
  );
  await worker.handle(initialize);
  const prompt = {
    requestId: "prompt-1",
    text: "Do the work",
    turnId: "turn-1",
    type: "prompt",
  } as const;
  await worker.handle(prompt);
  await worker.handle(prompt);
  assert.deepEqual(
    events.map((event) => event.type),
    ["initialized", "turn.started", "turn.completed", "turn.completed"],
  );
  assert.equal(
    (events[2] as Extract<ManagedPiWorkerEvent, { type: "turn.completed" }>)
      .responseText,
    "Finished",
  );
});

void test("passes one credential to the session factory without emitting it", async () => {
  const events: ManagedPiWorkerEvent[] = [];
  const credential = {
    auth: {
      access: "private-access",
      accountId: "private-account",
      expires: 2_000_000_000_000,
      refresh: "private-refresh",
      type: "oauth",
    },
    providerId: "openai-codex",
  } as const;
  let received: unknown;
  const worker = new ManagedPiWorker(
    (event) => {
      events.push(event);
    },
    (input) => {
      received = input.providerCredential;
      return Promise.resolve({
        abort: () => Promise.resolve(),
        dispose: () => void events.length,
        messages: [],
        prompt: () => Promise.resolve(),
        sessionId: "worker-session-credential",
      });
    },
  );
  await worker.handle({
    ...initialize,
    model: "openai-codex/gpt-5.5",
    providerCredential: credential,
  });
  assert.deepEqual(received, credential);
  const serializedEvents = JSON.stringify(events);
  assert.equal(serializedEvents.includes(credential.auth.access), false);
  assert.equal(serializedEvents.includes(credential.auth.refresh), false);
  assert.equal(serializedEvents.includes(credential.auth.accountId), false);
});

void test("reserves initialization before awaiting the session factory", async () => {
  const events: ManagedPiWorkerEvent[] = [];
  let factories = 0;
  let finish: ((session: ManagedPiSession) => void) | undefined;
  const worker = new ManagedPiWorker(
    (event) => {
      events.push(event);
    },
    () => {
      factories += 1;
      return new Promise<ManagedPiSession>((resolve) => (finish = resolve));
    },
  );
  const first = worker.handle(initialize);
  await worker.handle({ ...initialize, requestId: "initialize-2" });
  assert.equal(factories, 1);
  assert.equal(events[0]?.type, "error");
  assert.ok(finish);
  finish({
    abort: () => Promise.resolve(),
    dispose: () => void events.length,
    messages: [],
    prompt: () => Promise.resolve(),
    sessionId: "worker-session-reserved",
  });
  await first;
  assert.deepEqual(
    events.map((event) => event.type),
    ["error", "initialized"],
  );
});

void test("disposes a session completed during shutdown without late initialization", async () => {
  const events: ManagedPiWorkerEvent[] = [];
  let disposals = 0;
  let finish: ((session: ManagedPiSession) => void) | undefined;
  const worker = new ManagedPiWorker(
    (event) => {
      events.push(event);
    },
    () => new Promise<ManagedPiSession>((resolve) => (finish = resolve)),
  );
  const initializing = worker.handle(initialize);
  await Promise.resolve();
  const shuttingDown = worker.handle({
    requestId: "shutdown-during-initialize",
    type: "shutdown",
  });
  assert.ok(finish);
  finish({
    abort: () => Promise.resolve(),
    dispose: () => {
      disposals += 1;
    },
    messages: [],
    prompt: () => Promise.resolve(),
    sessionId: "worker-session-too-late",
  });
  await Promise.all([initializing, shuttingDown]);
  assert.equal(disposals, 1);
  assert.deepEqual(
    events.map((event) => event.type),
    ["shutdown.complete"],
  );
});

void test("acknowledges interruption only after abort settles", async () => {
  const events: ManagedPiWorkerEvent[] = [];
  let finishAbort: (() => void) | undefined;
  let finishPrompt: (() => void) | undefined;
  const session: ManagedPiSession = {
    abort: () => new Promise<void>((resolve) => (finishAbort = resolve)),
    dispose: () => void events.length,
    messages: [],
    prompt: () => new Promise<void>((resolve) => (finishPrompt = resolve)),
    sessionId: "worker-session-1",
  };
  const worker = new ManagedPiWorker(
    (event) => {
      events.push(event);
    },
    () => Promise.resolve(session),
  );
  await worker.handle(initialize);
  const prompting = worker.handle({
    requestId: "prompt-1",
    text: "Do the work",
    turnId: "turn-1",
    type: "prompt",
  });
  await Promise.resolve();
  const interrupting = worker.handle({
    requestId: "interrupt-1",
    turnId: "turn-1",
    type: "interrupt",
  });
  await Promise.resolve();
  assert.equal(
    events.some((event) => event.type === "turn.interrupted"),
    false,
  );
  assert.ok(finishAbort);
  finishAbort();
  await Promise.resolve();
  assert.equal(
    events.some((event) => event.type === "turn.interrupted"),
    false,
  );
  await worker.handle({
    requestId: "prompt-before-interrupt-settled",
    text: "Do not overlap",
    turnId: "turn-before-interrupt-settled",
    type: "prompt",
  });
  assert.equal(
    events.some(
      (event) =>
        event.type === "error" &&
        event.requestId === "prompt-before-interrupt-settled",
    ),
    true,
  );
  assert.ok(finishPrompt);
  finishPrompt();
  await Promise.all([prompting, interrupting]);
  assert.equal(
    events.some((event) => event.type === "turn.interrupted"),
    true,
  );
  assert.equal(
    events.some((event) => event.type === "turn.completed"),
    false,
  );
});

void test("replays request-scoped failures", async () => {
  const events: ManagedPiWorkerEvent[] = [];
  const worker = new ManagedPiWorker((event) => {
    events.push(event);
  });
  const prompt = {
    requestId: "prompt-before-initialize",
    text: "Too early",
    turnId: "turn-early",
    type: "prompt",
  } as const;
  await worker.handle(prompt);
  await worker.handle(prompt);
  assert.deepEqual(
    events.map((event) => event.type),
    ["error", "error"],
  );
  assert.deepEqual(events[1], events[0]);
});

void test("preserves the prompt outcome when abort fails", async () => {
  const events: ManagedPiWorkerEvent[] = [];
  let finishPrompt: (() => void) | undefined;
  const session: ManagedPiSession = {
    abort: () => Promise.reject(new Error("abort failed")),
    dispose: () => void events.length,
    messages: [
      {
        content: [{ text: "Completed anyway", type: "text" }],
        role: "assistant",
      },
    ],
    prompt: () => new Promise<void>((resolve) => (finishPrompt = resolve)),
    sessionId: "worker-session-1",
  };
  const worker = new ManagedPiWorker(
    (event) => {
      events.push(event);
    },
    () => Promise.resolve(session),
  );
  await worker.handle(initialize);
  const prompting = worker.handle({
    requestId: "prompt-abort-failure",
    text: "Do work",
    turnId: "turn-abort-failure",
    type: "prompt",
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const interrupting = worker.handle({
    requestId: "interrupt-abort-failure",
    turnId: "turn-abort-failure",
    type: "interrupt",
  });
  await Promise.resolve();
  assert.ok(finishPrompt);
  finishPrompt();
  await Promise.all([prompting, interrupting]);
  assert.deepEqual(
    events.map((event) => event.type),
    ["initialized", "turn.started", "error", "turn.completed"],
  );
});

void test("rejects conflicting request reuse without running a second prompt", async () => {
  const events: ManagedPiWorkerEvent[] = [];
  let prompts = 0;
  const worker = new ManagedPiWorker(
    (event) => {
      events.push(event);
    },
    () =>
      Promise.resolve({
        abort: () => Promise.resolve(),
        dispose: () => void events.length,
        messages: [
          { content: [{ text: "Done", type: "text" }], role: "assistant" },
        ],
        prompt: () => {
          prompts += 1;
          return Promise.resolve();
        },
        sessionId: "worker-session-1",
      }),
  );
  await worker.handle(initialize);
  await worker.handle({
    requestId: "prompt-1",
    text: "One",
    turnId: "turn-1",
    type: "prompt",
  });
  await worker.handle({
    requestId: "prompt-1",
    text: "Two",
    turnId: "turn-1",
    type: "prompt",
  });
  assert.equal(prompts, 1);
  assert.equal(
    events.some(
      (event) => event.type === "error" && event.code === "request_conflict",
    ),
    true,
  );
});
