import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import { Effect } from "effect";

import {
  createLocalNodeClient,
  LOCAL_NODE_CALL_METHODS,
  MaiaClientError,
} from "../index.js";

import { LOCAL_NODE_CALL_ENTRIES, type LocalNodeCallMethod } from "./call.js";

const at = "2026-10-03T12:00:00.000Z";
const session = {
  createdAt: at,
  id: "session_01",
  projectId: "project_01",
  revision: "2",
  schemaVersion: 4,
  state: "idle",
  title: "Fix the build",
  updatedAt: at,
  workspaceId: "workspace_01",
  workspaceRevision: "1",
} as const;
const rename = {
  commandId: "command_rename",
  expectedRevision: "1",
  sessionId: "session_01",
  title: "Fix the build",
} as const;
const renamed = {
  delivery: "new",
  method: "session.rename",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "2",
    commandId: rename.commandId,
    createdAt: at,
    eventCursor: "7",
    method: "session.rename",
    receiptId: "receipt_rename",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "session_01", type: "session" },
    updatedAt: at,
  },
  session,
} as const;
const resolved = {
  id: "session_01",
  kind: "session",
  label: "Fix the build",
  match: "name",
  method: "reference.resolve",
  outcome: "resolved",
  projectId: "project_01",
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
const hasCode =
  (code: string) =>
  (error: unknown): boolean =>
    error instanceof MaiaClientError && error.code === code;

void test("the typed call sends a descriptor-bound read and returns its typed result", async () => {
  const seen: unknown[] = [];
  const result = await clientFor(resolved, seen).call(
    "reference.resolve",
    { kind: "session", reference: "Fix the build" },
    options,
  );
  assert.equal(result.outcome === "resolved" ? result.id : "", "session_01");
  assert.deepEqual(seen, [
    {
      method: "reference.resolve",
      parameters: { kind: "session", reference: "Fix the build" },
    },
  ]);
});

void test("the typed call verifies a command's receipt echoes its command ID and target", async () => {
  assert.deepEqual(
    await clientFor(renamed).call("session.rename", rename, options),
    renamed,
  );
  await assert.rejects(
    clientFor(renamed).call(
      "session.rename",
      { ...rename, commandId: "command_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
  await assert.rejects(
    clientFor(renamed).call(
      "session.rename",
      { ...rename, sessionId: "session_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
});

void test("the typed call accepts the create receipt of the Session a fork made, and no other target", async () => {
  const fork = { commandId: "command_fork", sessionId: "session_source" };
  const forked = {
    delivery: "new",
    handoff: "Earlier turns.",
    method: "session.fork",
    path: "context-handoff",
    receipt: {
      ...renamed.receipt,
      commandId: fork.commandId,
      method: "session.create",
    },
    session,
    sourceSessionId: fork.sessionId,
  } as const;
  assert.deepEqual(
    await clientFor(forked).call("session.fork", fork, options),
    forked,
  );
  await assert.rejects(
    clientFor({
      ...forked,
      receipt: {
        ...forked.receipt,
        target: { id: "session_other", type: "session" },
      },
    }).call("session.fork", fork, options),
    hasCode("outcome_unknown"),
  );
  await assert.rejects(
    clientFor(forked).call(
      "session.fork",
      { ...fork, commandId: "command_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
});

void test("the typed call refuses another method's answer and invalid input", async () => {
  await assert.rejects(
    clientFor(renamed).call(
      "reference.resolve",
      { kind: "session", reference: "x" },
      options,
    ),
    hasCode("invalid_response"),
  );
  const seen: unknown[] = [];
  await assert.rejects(
    clientFor(resolved, seen).call(
      "reference.resolve",
      { kind: "session" },
      options,
    ),
    hasCode("invalid_request"),
  );
  assert.deepEqual(seen, []);
});

void test("the typed call refuses an operation that is not call-bound before sending", async () => {
  const seen: unknown[] = [];
  const call = clientFor(resolved, seen).call as (
    method: string,
    parameters: unknown,
    requestOptions: typeof options,
  ) => Promise<unknown>;
  await assert.rejects(
    call("session.show", { sessionId: "session_01" }, options),
    hasCode("invalid_request"),
  );
  assert.deepEqual(seen, []);
});

void test("the call-bound operations are the descriptors that bind the typed call", () => {
  const complete: [
    Exclude<LocalNodeCallMethod, (typeof LOCAL_NODE_CALL_ENTRIES)[number][0]>,
  ] extends [never]
    ? true
    : never = true;
  assert.equal(complete, true);
  assert.deepEqual(LOCAL_NODE_CALL_METHODS, [
    "session.fork",
    "session.rename",
    "reference.resolve",
    "events.read",
  ]);
  assert.deepEqual(
    LOCAL_NODE_CALL_ENTRIES,
    MAIA_FEATURE_OPERATIONS.filter(({ sdk }) => sdk.operation === "call").map(
      ({ method, policy }) => [method, policy.idempotency],
    ),
  );
});
