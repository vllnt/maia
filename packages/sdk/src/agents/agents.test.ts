import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-10-02T12:00:00.000Z";
const agentId = `agent_${"a".repeat(32)}`;
const digest = `sha256:${"c".repeat(64)}`;
const spec = {
  accountableActorId: "actor_local_user",
  harness: "claude-code",
  instruction: "Review pull requests.",
  name: "Reviewer",
  placement: "local",
} as const;
const agent = {
  contentDigest: digest,
  createdAt: at,
  id: agentId,
  projectId: "project_01",
  revision: "1",
  schemaVersion: "maia.agent/v1",
  spec,
  state: "active",
  updatedAt: at,
} as const;
const change = { kind: "create", projectId: "project_01", spec } as const;
const previewInput = { change, commandId: "command_01" } as const;
const confirmation = { inputDigest: digest, proof: "q".repeat(43) } as const;
const previewResult = {
  ...previewInput,
  ...confirmation,
  actorId: "actor_local_user",
  agentId,
  expiresAt: "2026-10-02T12:00:30.000Z",
  issuedAt: at,
  method: "agents.change.preview",
} as const;
const confirmInput = { ...previewInput, ...confirmation } as const;
const confirmResult = {
  actorId: "actor_local_user",
  agent,
  commandId: "command_01",
  delivery: "new",
  inputDigest: digest,
  kind: "create",
  method: "agents.change.confirm",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_01",
    createdAt: at,
    eventCursor: "3",
    method: "agents.change.confirm",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: agentId, type: "agent" },
    updatedAt: at,
  },
} as const;
const listInput = { limit: 10, projectId: "project_01" } as const;
const listResult = { items: [agent], method: "agents.list" } as const;
const showResult = { agent, method: "agents.show" } as const;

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

void test("Agents SDK maps list, show, preview and confirm losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(listResult, seen).listAgents(listInput, options),
    listResult,
  );
  assert.deepEqual(
    await clientFor(showResult, seen).showAgent({ agentId }, options),
    showResult,
  );
  assert.deepEqual(
    await clientFor(previewResult, seen).previewAgentChange(
      previewInput,
      options,
    ),
    previewResult,
  );
  assert.deepEqual(
    await clientFor(confirmResult, seen).confirmAgentChange(
      confirmInput,
      options,
    ),
    confirmResult,
  );
  assert.deepEqual(seen, [
    { method: "agents.list", parameters: listInput },
    { method: "agents.show", parameters: { agentId } },
    { method: "agents.change.preview", parameters: previewInput },
    { method: "agents.change.confirm", parameters: confirmInput },
  ]);
});

void test("Agents SDK maps detection and refuses an unknown shape", async () => {
  const detected = {
    harnesses: [
      { folders: [], found: false, id: "claude-code" },
      {
        folders: [{ path: "~/.agents/skills", scope: "user" }],
        found: true,
        id: "codex-cli",
        version: "0.9.0",
      },
    ],
    method: "agents.detect",
    scopes: { user: { status: "ok" } },
  } as const;
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(detected, seen).detectAgents({}, options),
    detected,
  );
  assert.deepEqual(seen, [{ method: "agents.detect", parameters: {} }]);
  await assert.rejects(
    clientFor({ ...detected, harnesses: [{ found: true }] }).detectAgents(
      {},
      options,
    ),
    (error) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});

void test("an Agent of another Project or id is an invalid response", async () => {
  await assert.rejects(
    clientFor(listResult).listAgents(
      { ...listInput, projectId: "project_02" },
      options,
    ),
    (error) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
  await assert.rejects(
    clientFor(showResult).showAgent(
      { agentId: `agent_${"b".repeat(32)}` },
      options,
    ),
    (error) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
  await assert.rejects(
    clientFor(showResult).showAgent({ agentId, revision: "2" }, options),
    (error) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});

void test("a preview of another change is an invalid response", async () => {
  await assert.rejects(
    clientFor(previewResult).previewAgentChange(
      {
        ...previewInput,
        change: { ...change, spec: { ...spec, name: "Other" } },
      },
      options,
    ),
    (error) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});

void test("a confirm whose echo differs from the request has an unknown outcome", async () => {
  await assert.rejects(
    clientFor(confirmResult).confirmAgentChange(
      {
        ...confirmInput,
        change: { ...change, spec: { ...spec, name: "Other" } },
      },
      options,
    ),
    (error) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
});
