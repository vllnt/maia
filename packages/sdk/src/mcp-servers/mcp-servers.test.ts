import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-12-01T12:00:00.000Z";
const digest = `sha256:${"c".repeat(64)}`;
const server = {
  name: "docs",
  transport: { args: ["--stdio"], command: "/usr/bin/docs-mcp", kind: "stdio" },
} as const;
const record = {
  actorId: "actor_local_user",
  createdAt: at,
  name: "docs",
  revision: "1",
  schemaVersion: "maia.mcp-server/v1",
  state: "active",
  transport: server.transport,
  updatedAt: at,
} as const;
const change = { kind: "add", server } as const;
const previewInput = { change, commandId: "command_01" } as const;
const confirmation = { inputDigest: digest, proof: "q".repeat(43) } as const;
const previewResult = {
  ...previewInput,
  ...confirmation,
  actorId: "actor_local_user",
  expiresAt: "2026-12-01T12:00:30.000Z",
  issuedAt: at,
  method: "mcp.servers.change.preview",
} as const;
const confirmInput = { ...previewInput, ...confirmation } as const;
const confirmResult = {
  actorId: "actor_local_user",
  commandId: "command_01",
  delivery: "new",
  inputDigest: digest,
  kind: "add",
  method: "mcp.servers.change.confirm",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_01",
    createdAt: at,
    eventCursor: "3",
    method: "mcp.servers.change.confirm",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "docs", type: "mcp_server" },
    updatedAt: at,
  },
  server: record,
} as const;
const listResult = { items: [record], method: "mcp.servers.list" } as const;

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

void test("MCP server SDK maps list, preview and confirm losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(listResult, seen).listMcpServers({}, options),
    listResult,
  );
  assert.deepEqual(
    await clientFor(previewResult, seen).previewMcpServerChange(
      previewInput,
      options,
    ),
    previewResult,
  );
  assert.deepEqual(
    await clientFor(confirmResult, seen).confirmMcpServerChange(
      confirmInput,
      options,
    ),
    confirmResult,
  );
  assert.deepEqual(seen, [
    { method: "mcp.servers.list", parameters: {} },
    { method: "mcp.servers.change.preview", parameters: previewInput },
    { method: "mcp.servers.change.confirm", parameters: confirmInput },
  ]);
});

void test("a confirm for another server is an unknown outcome and a mismatched preview is invalid", async () => {
  await assert.rejects(
    clientFor({
      ...confirmResult,
      server: {
        ...record,
        transport: { kind: "http", url: "https://mcp.example.com/" },
      },
    }).confirmMcpServerChange(confirmInput, options),
    (error) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
  await assert.rejects(
    clientFor({
      ...previewResult,
      commandId: "command_02",
    }).previewMcpServerChange(previewInput, options),
    (error) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});
