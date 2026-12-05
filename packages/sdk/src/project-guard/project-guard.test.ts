import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-10-02T12:00:00.000Z";
const limits = {
  maxDepth: 2,
  maxLeasesPerSession: 4,
  maxLiveChildren: 3,
  maxMessagesPerMinute: 30,
} as const;
const guard = {
  approvalGrants: { coordinator: "none" },
  browserNetwork: "public",
  limits,
  projectId: "project_01",
  revision: "1",
  schemaVersion: "maia.session-guard/v1",
  source: "project",
  updatedAt: at,
} as const;
const previewInput = {
  commandId: "command_01",
  expectedRevision: "0",
  limits,
  projectId: "project_01",
} as const;
const confirmation = {
  inputDigest: `sha256:${"c".repeat(64)}`,
  proof: "q".repeat(43),
} as const;
const previewResult = {
  ...previewInput,
  ...confirmation,
  actorId: "actor_local_user",
  approvalGrants: { coordinator: "none" },
  browserNetwork: "public",
  current: {
    approvalGrants: { coordinator: "none" },
    browserNetwork: "public",
    limits: { ...limits, maxDepth: 1 },
    projectId: "project_01",
    revision: "0",
    schemaVersion: "maia.session-guard/v1",
    source: "default",
  },
  expiresAt: "2026-10-02T12:00:30.000Z",
  issuedAt: at,
  method: "project.guard.preview",
} as const;
const setInput = { ...previewInput, ...confirmation } as const;
const setResult = {
  commandId: "command_01",
  delivery: "new",
  expectedRevision: "0",
  guard,
  inputDigest: confirmation.inputDigest,
  method: "project.guard.confirm",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_01",
    createdAt: at,
    eventCursor: "3",
    method: "project.guard.confirm",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "project_01", type: "project_guard" },
    updatedAt: at,
  },
} as const;
const showResult = { guard, method: "project.guard.show" } as const;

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

void test("Project guard SDK maps show, preview and confirm losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(showResult, seen).showProjectGuard(
      { projectId: "project_01" },
      options,
    ),
    showResult,
  );
  assert.deepEqual(
    await clientFor(previewResult, seen).previewProjectGuard(
      previewInput,
      options,
    ),
    previewResult,
  );
  assert.deepEqual(
    await clientFor(setResult, seen).confirmProjectGuard(setInput, options),
    setResult,
  );
  assert.deepEqual(seen, [
    { method: "project.guard.show", parameters: { projectId: "project_01" } },
    { method: "project.guard.preview", parameters: previewInput },
    { method: "project.guard.confirm", parameters: setInput },
  ]);
});

void test("a guard for another Project is an invalid response", async () => {
  await assert.rejects(
    clientFor(showResult).showProjectGuard(
      { projectId: "project_02" },
      options,
    ),
    (error) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});

void test("a confirm whose echo differs from the request has an unknown outcome", async () => {
  await assert.rejects(
    clientFor(setResult).confirmProjectGuard(
      { ...setInput, limits: { ...limits, maxDepth: 3 } },
      options,
    ),
    (error) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
});
