import assert from "node:assert/strict";
import test from "node:test";

import {
  encodeManagedPiWorkerCommand,
  encodeManagedPiWorkerEvent,
  MANAGED_PI_WORKER_MAX_INPUT_BYTES,
  ManagedPiWorkerProtocolError,
  parseManagedPiWorkerCommand,
  parseManagedPiWorkerEvent,
} from "./protocol.js";

void test("parses exact managed Pi commands", () => {
  assert.deepEqual(
    parseManagedPiWorkerCommand(
      JSON.stringify({
        agentDirectory: "/private/agent",
        history: [{ inputText: "one", responseText: "two" }],
        protocolVersion: 1,
        requestId: "request-1",
        sessionId: "session-1",
        type: "initialize",
        workingDirectory: "/workspace",
      }),
    ),
    {
      agentDirectory: "/private/agent",
      history: [{ inputText: "one", responseText: "two" }],
      protocolVersion: 1,
      requestId: "request-1",
      sessionId: "session-1",
      type: "initialize",
      workingDirectory: "/workspace",
    },
  );
  assert.deepEqual(
    parseManagedPiWorkerCommand(
      JSON.stringify({
        requestId: "request-2",
        text: "Do the work",
        turnId: "turn-1",
        type: "prompt",
      }),
    ),
    {
      requestId: "request-2",
      text: "Do the work",
      turnId: "turn-1",
      type: "prompt",
    },
  );
});

void test("accepts only a model-bound bounded OAuth credential", () => {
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
  const command = parseManagedPiWorkerCommand(
    JSON.stringify({
      agentDirectory: "/private/agent",
      history: [],
      model: "openai-codex/gpt-5.5",
      protocolVersion: 1,
      providerCredential: credential,
      requestId: "request-credential",
      sessionId: "session-credential",
      type: "initialize",
      workingDirectory: "/workspace",
    }),
  );
  assert.deepEqual(
    command.type === "initialize" ? command.providerCredential : undefined,
    credential,
  );
  assert.throws(
    () =>
      parseManagedPiWorkerCommand(
        JSON.stringify({
          agentDirectory: "/private/agent",
          history: [],
          model: "anthropic/claude",
          protocolVersion: 1,
          providerCredential: credential,
          requestId: "request-mismatch",
          sessionId: "session-credential",
          type: "initialize",
          workingDirectory: "/workspace",
        }),
      ),
    /credential is invalid/u,
  );
  assert.throws(
    () =>
      parseManagedPiWorkerCommand(
        JSON.stringify({
          agentDirectory: "/private/agent",
          history: [],
          model: "openai-codex/gpt-5.5",
          protocolVersion: 1,
          providerCredential: {
            ...credential,
            auth: { ...credential.auth, access: "x".repeat(24 * 1024 + 1) },
          },
          requestId: "request-oversized-credential",
          sessionId: "session-credential",
          type: "initialize",
          workingDirectory: "/workspace",
        }),
      ),
    /access token is invalid/u,
  );
});

void test("accepts an access-only subscription credential", () => {
  const credential = {
    auth: {
      access: "private-access",
      accountId: "openrouter",
      expires: Number.MAX_SAFE_INTEGER,
      refresh: "",
      type: "oauth",
    },
    providerId: "openrouter",
  } as const;
  const command = parseManagedPiWorkerCommand(
    JSON.stringify({
      agentDirectory: "/private/agent",
      history: [],
      model: "openrouter/auto",
      protocolVersion: 1,
      providerCredential: credential,
      requestId: "request-openrouter",
      sessionId: "session-openrouter",
      type: "initialize",
      workingDirectory: "/workspace",
    }),
  );
  assert.deepEqual(
    command.type === "initialize" ? command.providerCredential : undefined,
    credential,
  );
});

void test("rejects excess fields, unsupported versions, and oversized records", () => {
  assert.throws(
    () =>
      parseManagedPiWorkerCommand(
        JSON.stringify({ requestId: "r1", type: "shutdown", unsafe: true }),
      ),
    ManagedPiWorkerProtocolError,
  );
  assert.throws(
    () =>
      parseManagedPiWorkerCommand(
        JSON.stringify({
          agentDirectory: "/agent",
          history: [],
          protocolVersion: 2,
          requestId: "r1",
          sessionId: "s1",
          type: "initialize",
          workingDirectory: "/workspace",
        }),
      ),
    /unsupported/u,
  );
  assert.throws(
    () =>
      parseManagedPiWorkerCommand(
        "x".repeat(MANAGED_PI_WORKER_MAX_INPUT_BYTES + 1),
      ),
    /too large/u,
  );
  assert.throws(
    () => parseManagedPiWorkerCommand('{"requestId":"r1","type":"shutdown"}\r'),
    ManagedPiWorkerProtocolError,
  );
});

void test("encodes one validated LF-terminated command", () => {
  const command = { requestId: "request-3", type: "shutdown" } as const;
  const encoded = encodeManagedPiWorkerCommand(command);
  assert.equal(encoded, '{"requestId":"request-3","type":"shutdown"}\n');
  assert.deepEqual(parseManagedPiWorkerCommand(encoded.slice(0, -1)), command);
});

void test("encodes and parses one bounded NDJSON event", () => {
  const event = {
    protocolVersion: 1,
    requestId: "request-1",
    type: "initialized",
    workerSessionId: "worker-1",
  } as const;
  const encoded = encodeManagedPiWorkerEvent(event);
  assert.equal(
    encoded,
    '{"protocolVersion":1,"requestId":"request-1","type":"initialized","workerSessionId":"worker-1"}\n',
  );
  assert.deepEqual(parseManagedPiWorkerEvent(encoded.slice(0, -1)), event);
  assert.throws(
    () =>
      parseManagedPiWorkerEvent(
        '{"type":"turn.completed","requestId":"r1","turnId":"t1","responseText":""}',
      ),
    ManagedPiWorkerProtocolError,
  );
});
