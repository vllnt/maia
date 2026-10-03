import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-08-21T00:00:00.000Z";
const container = {
  createdAt: at,
  id: "container_01",
  name: "Personal",
  revision: "1",
  schemaVersion: "maia.container/v1",
  updatedAt: at,
} as const;
const input = { commandId: "command_01", name: "Personal" };
const rename = { ...input, containerId: container.id, expectedRevision: "1" };
const confirmation = {
  inputDigest: `sha256:${"a".repeat(64)}`,
  proof: "p".repeat(43),
};
const issued = {
  ...confirmation,
  actorId: "actor_local_user",
  expiresAt: "2026-08-21T00:02:00.000Z",
  issuedAt: at,
};
const preview = {
  ...input,
  ...issued,
  containerId: container.id,
  method: "container.create.preview",
};
const renamePreview = {
  ...rename,
  ...issued,
  method: "container.rename.preview",
};
const receipt = {
  actorId: issued.actorId,
  aggregateRevision: "1",
  commandId: input.commandId,
  createdAt: at,
  eventCursor: "1",
  method: "container.create.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: container.id, type: "container" },
  updatedAt: at,
};
const created = {
  actorId: issued.actorId,
  commandId: input.commandId,
  container,
  delivery: "new",
  inputDigest: confirmation.inputDigest,
  method: receipt.method,
  receipt,
};
const renamed = {
  ...created,
  container: { ...container, revision: "2" },
  expectedRevision: "1",
  method: "container.rename.confirm",
  receipt: {
    ...receipt,
    aggregateRevision: "2",
    method: "container.rename.confirm",
  },
};
const list = {
  items: [container],
  method: "container.list",
  nextCursor: "cursor_01",
};
const show = {
  container,
  method: "container.show",
  nextCursor: "cursor_01",
  projects: [{ id: "project_01", name: "Notes", revision: "1" }],
};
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

void test("container SDK maps all six methods losslessly with cancellation", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const signal = new AbortController().signal;
      const options = { messageId: "request_01", signal };
      const calls = [
        {
          invoke: (client: ReturnType<typeof clientFor>) =>
            client.listContainers(
              { afterCursor: "cursor_00", limit: 100 },
              options,
            ),
          method: "container.list",
          parameters: { afterCursor: "cursor_00", limit: 100 },
          result: list,
        },
        {
          invoke: (client: ReturnType<typeof clientFor>) =>
            client.showContainer(
              { containerId: container.id, limit: 100 },
              options,
            ),
          method: "container.show",
          parameters: { containerId: container.id, limit: 100 },
          result: show,
        },
        {
          invoke: (client: ReturnType<typeof clientFor>) =>
            client.previewContainerCreate(input, options),
          method: "container.create.preview",
          parameters: input,
          result: preview,
        },
        {
          invoke: (client: ReturnType<typeof clientFor>) =>
            client.confirmContainerCreate(
              { ...input, ...confirmation },
              options,
            ),
          method: "container.create.confirm",
          parameters: { ...input, ...confirmation },
          result: created,
        },
        {
          invoke: (client: ReturnType<typeof clientFor>) =>
            client.previewContainerRename(rename, options),
          method: "container.rename.preview",
          parameters: rename,
          result: renamePreview,
        },
        {
          invoke: (client: ReturnType<typeof clientFor>) =>
            client.confirmContainerRename(
              { ...rename, ...confirmation },
              options,
            ),
          method: "container.rename.confirm",
          parameters: { ...rename, ...confirmation },
          result: renamed,
        },
      ];
      yield* Effect.forEach(calls, (entry) =>
        Effect.gen(function* () {
          const client = clientFor(entry.result, (payload, actualSignal) => {
            assert.deepEqual(payload, {
              method: entry.method,
              parameters: entry.parameters,
            });
            assert.equal(actualSignal, signal);
          });
          const result = yield* Effect.promise<unknown>(() =>
            entry.invoke(client),
          );
          assert.deepEqual(result, entry.result);
        }),
      );
    }),
  ));
void test("container SDK rejects mismatched preview identities and CAS", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        [{ name: "Other" }, { commandId: "other" }],
        (patch) =>
          Effect.promise(() =>
            assert.rejects(
              clientFor({ ...preview, ...patch }).previewContainerCreate(
                input,
                { messageId: "request_01" },
              ),
              invalidResponse,
            ),
          ),
      );
      yield* Effect.forEach(
        [
          { containerId: "container_other" },
          { expectedRevision: "2" },
          { name: "Other" },
          { commandId: "other" },
        ],
        (patch) =>
          Effect.promise(() =>
            assert.rejects(
              clientFor({ ...renamePreview, ...patch }).previewContainerRename(
                rename,
                { messageId: "request_01" },
              ),
              invalidResponse,
            ),
          ),
      );
    }),
  ));
void test("container SDK rejects wrong confirmation digest, target, receipt and page size", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        [
          { ...created, inputDigest: `sha256:${"b".repeat(64)}` },
          { ...created, container: { ...container, name: "Other" } },
          {
            ...created,
            commandId: "other",
            receipt: { ...receipt, commandId: "other" },
          },
          {
            ...created,
            receipt: {
              ...receipt,
              target: { id: "container_other", type: "container" },
            },
          },
        ],
        (result) =>
          Effect.promise(() =>
            assert.rejects(
              clientFor(result).confirmContainerCreate(
                { ...input, ...confirmation },
                { messageId: "request_01" },
              ),
              invalidResponse,
            ),
          ),
      );
      const other = {
        ...renamed,
        container: { ...renamed.container, id: "container_other" },
        receipt: {
          ...renamed.receipt,
          target: { id: "container_other", type: "container" },
        },
      };
      yield* Effect.promise(() =>
        assert.rejects(
          clientFor(other).confirmContainerRename(
            { ...rename, ...confirmation },
            { messageId: "request_01" },
          ),
          invalidResponse,
        ),
      );
      yield* Effect.promise(() =>
        assert.rejects(
          clientFor(show).showContainer(
            { containerId: "container_other", limit: 100 },
            { messageId: "request_01" },
          ),
          invalidResponse,
        ),
      );
      yield* Effect.promise(() =>
        assert.rejects(
          clientFor({
            ...list,
            items: [container, { ...container, id: "container_other" }],
          }).listContainers({ limit: 1 }, { messageId: "request_01" }),
          invalidResponse,
        ),
      );
    }),
  ));
void test("container SDK rejects malformed input before transport and preserves duplicate receipts", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let calls = 0;
      const client = clientFor(created, () => {
        calls += 1;
      });
      yield* Effect.promise(() =>
        assert.rejects(
          client.confirmContainerCreate(
            { ...input, ...confirmation, proof: "bad" },
            { messageId: "request_01" },
          ),
        ),
      );
      assert.equal(calls, 0);
      const duplicate = { ...created, delivery: "duplicate" };
      const result = yield* Effect.promise(() =>
        clientFor(duplicate).confirmContainerCreate(
          { ...input, ...confirmation },
          { messageId: "request_02" },
        ),
      );
      assert.deepEqual(result, duplicate);
    }),
  ));
const index = {
  items: [
    {
      container,
      projectCount: 2,
      projects: [
        { id: "project_01", name: "Notes", path: "/work/notes", revision: "1" },
      ],
    },
    {
      container: { ...container, id: "container_02" },
      projectCount: 0,
      projects: [],
    },
  ],
  method: "container.index.list",
  nextCursor: "cursor_2_0_a",
};
void test("container index SDK forwards one page request and returns the page", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const signal = new AbortController().signal;
      const parameters = { afterCursor: "cursor_1_1_a", limit: 2 };
      const result = yield* Effect.promise(() =>
        clientFor(index, (payload, actualSignal) => {
          assert.deepEqual(payload, {
            method: "container.index.list",
            parameters,
          });
          assert.equal(actualSignal, signal);
        }).listContainerIndex(parameters, { messageId: "request_01", signal }),
      );
      assert.deepEqual(result, index);
    }),
  ));
/** One more row than the contract allows: 501 Workspaces that group no Project. */
const oversizedIndex = {
  items: Array.from({ length: 501 }, (_, position) => ({
    container: { ...container, id: `container_${String(position)}` },
    projectCount: 0,
    projects: [],
  })),
  method: "container.index.list",
};
void test("container index SDK rejects a page over the protocol's 500 rows, or another method", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        [oversizedIndex, { ...index, method: "container.list" }],
        (result) =>
          Effect.promise(() =>
            assert.rejects(
              clientFor(result).listContainerIndex(
                { limit: 500 },
                { messageId: "request_01" },
              ),
              invalidResponse,
            ),
          ),
      );
    }),
  ));
