import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const input = {
  commandId: "grant_01",
  definitionRef: {
    contentDigest: `sha256:${"a".repeat(64)}`,
    key: "assistant",
    version: "v1",
  },
  expectedSessionRevision: "2",
  expectedWorkspaceRevision: "1",
  operationIds: ["session.show", "session.list", "session.show"],
  sessionId: "session_01",
  workspaceId: "workspace_01",
} as const;
const issuedAt = "2026-08-21T00:00:00.000Z";
const confirmation = {
  ...input,
  inputDigest: `sha256:${"b".repeat(64)}`,
  proof: "p".repeat(43),
};
const preview = {
  ...confirmation,
  actorId: "actor_local_user",
  expiresAt: "2026-08-21T00:02:00.000Z",
  issuedAt,
  method: "session.agent-permission.preview",
  operationIds: ["session.list", "session.show"],
} as const;
const grant = {
  ...input,
  actorId: preview.actorId,
  grantedAt: issuedAt,
  inputDigest: confirmation.inputDigest,
  operationIds: preview.operationIds,
  revision: "1",
} as const;
const confirmed = {
  delivery: "new",
  grant,
  method: "session.agent-permission.confirm",
  receipt: {
    actorId: grant.actorId,
    aggregateRevision: "1",
    commandId: input.commandId,
    createdAt: issuedAt,
    eventCursor: "1",
    method: "session.agent-permission.confirm",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: input.sessionId, type: "session-agent-permission" },
    updatedAt: issuedAt,
  },
} as const;
const clientFor = (
  result: unknown,
  capture?: (payload: unknown, signal: AbortSignal | undefined) => void,
) =>
  createLocalNodeClient({
    request: (envelope, options) =>
      Effect.runPromise(
        Effect.sync(() => {
          capture?.(envelope.payload, options?.signal);
          return {
            correlationId: envelope.messageId,
            kind: "response",
            messageId: "response_01",
            payload: { ok: true, result },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          };
        }),
      ),
  });
const invalidResponse = (error: unknown) =>
  error instanceof MaiaClientError &&
  error.code === "invalid_response" &&
  !error.message.includes(confirmation.proof);

void test("grant SDK preserves exact requests, cancellation and normalized Node results", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const signal = new AbortController().signal;
      yield* Effect.forEach(
        [
          ["previewAgentPermission", input, preview],
          ["confirmAgentPermission", confirmation, confirmed],
        ] as const,
        ([action, parameters, output]) =>
          Effect.gen(function* () {
            const client = clientFor(output, (payload, actualSignal) => {
              assert.deepEqual(payload, { method: output.method, parameters });
              assert.equal(actualSignal, signal);
            });
            const result = yield* Effect.promise<unknown>(() =>
              action === "previewAgentPermission"
                ? client.previewAgentPermission(input, {
                    messageId: "request_01",
                    signal,
                  })
                : client.confirmAgentPermission(confirmation, {
                    messageId: "request_01",
                    signal,
                  }),
            );
            assert.deepEqual(result, output);
          }),
      );
    }),
  ));
void test("grant SDK rejects every mismatched binding and confirmation digest", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        [
          { commandId: "other" },
          { sessionId: "other" },
          { workspaceId: "other" },
          { expectedSessionRevision: "3" },
          { expectedWorkspaceRevision: "3" },
          { definitionRef: { ...input.definitionRef, key: "other" } },
          { definitionRef: { ...input.definitionRef, version: "v2" } },
          {
            definitionRef: {
              ...input.definitionRef,
              contentDigest: `sha256:${"c".repeat(64)}`,
            },
          },
          { operationIds: ["node.status"] },
        ],
        (patch) =>
          Effect.gen(function* () {
            yield* Effect.promise(() =>
              assert.rejects(
                clientFor({ ...preview, ...patch }).previewAgentPermission(
                  input,
                  {
                    messageId: "request_01",
                  },
                ),
                invalidResponse,
              ),
            );
            const changed = { ...grant, ...patch };
            const result = {
              ...confirmed,
              grant: changed,
              receipt: {
                ...confirmed.receipt,
                commandId: changed.commandId,
                target: { ...confirmed.receipt.target, id: changed.sessionId },
              },
            };
            yield* Effect.promise(() =>
              assert.rejects(
                clientFor(result).confirmAgentPermission(confirmation, {
                  messageId: "request_01",
                }),
                invalidResponse,
              ),
            );
          }),
      );
      yield* Effect.promise(() =>
        assert.rejects(
          clientFor({
            ...confirmed,
            grant: { ...grant, inputDigest: `sha256:${"c".repeat(64)}` },
          }).confirmAgentPermission(confirmation, { messageId: "request_01" }),
          invalidResponse,
        ),
      );
    }),
  ));
void test("grant SDK rejects malformed authority before transport and proof-bearing confirmation results", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let requests = 0;
      const client = clientFor(preview, () => {
        requests += 1;
      });
      yield* Effect.promise(() =>
        assert.rejects(
          client.previewAgentPermission(
            { ...input, actorId: "caller" } as typeof input,
            { messageId: "request_01" },
          ),
          (error: unknown) =>
            error instanceof MaiaClientError &&
            error.code === "invalid_request",
        ),
      );
      assert.equal(requests, 0);
      yield* Effect.promise(() =>
        assert.rejects(
          clientFor({
            ...confirmed,
            proof: confirmation.proof,
          }).confirmAgentPermission(confirmation, { messageId: "request_01" }),
          invalidResponse,
        ),
      );
    }),
  ));
