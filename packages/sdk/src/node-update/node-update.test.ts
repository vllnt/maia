import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const showResult = {
  method: "node.update.show",
  nodes: [{ name: "node-a", version: "0.1.0-b" }],
  paused: false,
  revision: "0",
} as const;
const pauseInput = { commandId: "command_01", reason: "demo freeze" } as const;
const pauseResult = {
  method: "node.update.pause",
  paused: true,
  reason: "demo freeze",
  receiptId: "receipt_01",
  replayed: false,
  revision: "1",
} as const;
const resumeInput = { commandId: "command_02" } as const;
const resumeResult = {
  method: "node.update.resume",
  paused: false,
  receiptId: "receipt_02",
  replayed: false,
  revision: "2",
} as const;
const previewInput = { commandId: "command_03", node: "node-a" } as const;
const previewResult = {
  commandId: "command_03",
  from: "0.1.0-b",
  inputDigest: "c".repeat(64),
  method: "node.update.rollback.preview",
  node: "node-a",
  proof: "q".repeat(43),
  revision: "2",
  validUntil: "2026-11-21T10:00:30.000Z",
} as const;
const { method: _method, ...confirmInput } = previewResult;
const confirmResult = {
  from: "0.1.0-b",
  method: "node.update.rollback.confirm",
  node: "node-a",
  receiptId: "receipt_03",
  replayed: false,
  revision: "3",
} as const;

const applyInput = { commandId: "command_05", node: "node-a" } as const;
const applyPreviewResult = {
  commandId: "command_05",
  from: "0.1.0-b",
  inputDigest: "d".repeat(64),
  method: "node.update.apply.preview",
  node: "node-a",
  proof: "r".repeat(43),
  revision: "0",
  to: "0.1.0-c",
  validUntil: "2026-11-21T10:00:30.000Z",
} as const;
const { method: _applyMethod, ...applyConfirmInput } = applyPreviewResult;
const applyConfirmResult = {
  from: "0.1.0-b",
  method: "node.update.apply.confirm",
  node: "node-a",
  receiptId: "receipt_05",
  replayed: false,
  revision: "1",
  to: "0.1.0-c",
} as const;

const nil: null = JSON.parse("null");

const checkResult = {
  available: "0.1.0-c",
  channel: "canary",
  checkedAt: "2026-11-21T09:00:00.000Z",
  current: "0.1.0-b",
  method: "node.update.check",
  node: "node-a",
  paused: nil,
  policy: { revision: "1", value: "notify" },
  requested: nil,
  revision: "0",
  web: nil,
} as const;
const policyGetResult = {
  method: "node.update.policy.get",
  revision: "1",
  value: "notify",
} as const;
const policySetInput = {
  commandId: "command_04",
  revision: "1",
  value: "manual",
} as const;
const policySetResult = {
  method: "node.update.policy.set",
  receiptId: "receipt_04",
  replayed: false,
  revision: "2",
  value: "manual",
} as const;

const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Effect.runPromise(
        Effect.succeed({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      );
    },
  });
const options = { messageId: "request_01" };
const failsWith = (code: string) => (error: unknown) =>
  error instanceof MaiaClientError && error.code === code;

void test("Node update SDK maps each operation losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(showResult, seen).showNodeUpdate(options),
    showResult,
  );
  assert.deepEqual(
    await clientFor(pauseResult, seen).pauseNodeUpdate(pauseInput, options),
    pauseResult,
  );
  assert.deepEqual(
    await clientFor(resumeResult, seen).resumeNodeUpdate(resumeInput, options),
    resumeResult,
  );
  assert.deepEqual(
    await clientFor(previewResult, seen).previewNodeUpdateRollback(
      previewInput,
      options,
    ),
    previewResult,
  );
  assert.deepEqual(
    await clientFor(confirmResult, seen).confirmNodeUpdateRollback(
      confirmInput,
      options,
    ),
    confirmResult,
  );
  assert.deepEqual(
    await clientFor(applyPreviewResult, seen).previewNodeUpdateApply(
      applyInput,
      options,
    ),
    applyPreviewResult,
  );
  assert.deepEqual(
    await clientFor(applyConfirmResult, seen).confirmNodeUpdateApply(
      applyConfirmInput,
      options,
    ),
    applyConfirmResult,
  );
  assert.deepEqual(
    await clientFor(checkResult, seen).checkNodeUpdate(options),
    checkResult,
  );
  assert.deepEqual(
    await clientFor(policyGetResult, seen).getNodeUpdatePolicy(options),
    policyGetResult,
  );
  assert.deepEqual(
    await clientFor(policySetResult, seen).setNodeUpdatePolicy(
      policySetInput,
      options,
    ),
    policySetResult,
  );
  assert.deepEqual(
    seen.map((payload) => String(Reflect.get(new Object(payload), "method"))),
    [
      "node.update.show",
      "node.update.pause",
      "node.update.resume",
      "node.update.rollback.preview",
      "node.update.rollback.confirm",
      "node.update.apply.preview",
      "node.update.apply.confirm",
      "node.update.check",
      "node.update.policy.get",
      "node.update.policy.set",
    ],
  );
});

void test("a check carries the update a person requested", async () => {
  const requested = { at: "2026-11-21T09:05:00.000Z", version: "0.1.0-c" };
  assert.deepEqual(
    await clientFor({ ...checkResult, requested }).checkNodeUpdate(options),
    { ...checkResult, requested },
  );
  await assert.rejects(
    clientFor({
      ...checkResult,
      requested: { at: "tomorrow", version: "0.1.0-c" },
    }).checkNodeUpdate(options),
    failsWith("invalid_response"),
  );
});

const statusResult = {
  blocking: [
    { sessionId: "session_01", why: "waiting-approval" },
    { sessionId: "session_02", why: "turn" },
  ],
  blockingTotal: 2,
  idle: false,
  last: nil,
  method: "node.update.status",
  settings: nil,
  waiting: { since: "2026-11-21T09:00:00.000Z", version: "0.1.0-c" },
} as const;

void test("a status asks for node.update.status with no parameter and returns what the Node answered", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(statusResult, seen).showNodeUpdateStatus(options),
    statusResult,
  );
  assert.deepEqual(seen, [{ method: "node.update.status", parameters: {} }]);
});

void test("a status with a key the contract does not know, or a reason it does not know, is an invalid response", async () => {
  await assert.rejects(
    clientFor({ ...statusResult, extra: true }).showNodeUpdateStatus(options),
    failsWith("invalid_response"),
  );
  await assert.rejects(
    clientFor({
      ...statusResult,
      blocking: [{ sessionId: "session_01", why: "running" }],
    }).showNodeUpdateStatus(options),
    failsWith("invalid_response"),
  );
});

void test("a check carries the web app the updater remembers", async () => {
  const web = {
    failure: {
      at: "2026-11-21T09:05:00.000Z",
      attempts: 2,
      text: "The swap program ended with status 1.",
      version: "0.1.0-c",
    },
    live: { at: "2026-11-21T09:00:00.000Z", version: "0.1.0-b" },
  };
  assert.deepEqual(
    await clientFor({ ...checkResult, web }).checkNodeUpdate(options),
    { ...checkResult, web },
  );
  await assert.rejects(
    clientFor({
      ...checkResult,
      web: { ...web, failure: { ...web.failure, attempts: 0 } },
    }).checkNodeUpdate(options),
    failsWith("invalid_response"),
  );
});

void test("a policy change that differs from its request is an unknown outcome", async () => {
  await Promise.all(
    [{ value: "automatic" }, { revision: "3" }, { revision: "1" }].map(
      (patch) =>
        assert.rejects(
          clientFor({ ...policySetResult, ...patch }).setNodeUpdatePolicy(
            policySetInput,
            options,
          ),
          failsWith("outcome_unknown"),
        ),
    ),
  );
});

void test("a preview for another Node or command is invalid", async () => {
  await Promise.all(
    [{ node: "node-b" }, { commandId: "command_09" }].map((patch) =>
      assert.rejects(
        clientFor({ ...previewResult, ...patch }).previewNodeUpdateRollback(
          previewInput,
          options,
        ),
        failsWith("invalid_response"),
      ),
    ),
  );
});

void test("an update preview for another Node or command is invalid", async () => {
  await Promise.all(
    [{ node: "node-b" }, { commandId: "command_09" }].map((patch) =>
      assert.rejects(
        clientFor({ ...applyPreviewResult, ...patch }).previewNodeUpdateApply(
          applyInput,
          options,
        ),
        failsWith("invalid_response"),
      ),
    ),
  );
});

void test("an update confirmation that differs from its request is an unknown outcome", async () => {
  await Promise.all(
    [
      { node: "node-b" },
      { from: "0.1.0-c" },
      { to: "0.1.0-d" },
      { revision: "4" },
    ].map((patch) =>
      assert.rejects(
        clientFor({ ...applyConfirmResult, ...patch }).confirmNodeUpdateApply(
          applyConfirmInput,
          options,
        ),
        failsWith("outcome_unknown"),
      ),
    ),
  );
});

void test("a confirm or pause that differs from its request is an unknown outcome", async () => {
  await Promise.all(
    [{ node: "node-b" }, { from: "0.1.0-c" }, { revision: "4" }].map((patch) =>
      assert.rejects(
        clientFor({ ...confirmResult, ...patch }).confirmNodeUpdateRollback(
          confirmInput,
          options,
        ),
        failsWith("outcome_unknown"),
      ),
    ),
  );
  await assert.rejects(
    clientFor({ ...pauseResult, reason: "other" }).pauseNodeUpdate(
      pauseInput,
      options,
    ),
    failsWith("outcome_unknown"),
  );
});
