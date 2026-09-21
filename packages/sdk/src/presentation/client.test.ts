import assert from "node:assert/strict";
import test from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const parameters = {
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: 2,
  page: { limit: 1 },
  viewId: "view_one",
} as const;
const result = {
  authority: "operator-local",
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: 2,
  method: "presentation.workspace-directory.show",
  nodeInstanceId: "instance_one",
  releaseQualified: false,
  resources: { items: [], method: "container.list" },
  spec: {
    elements: {
      directory: { children: [], props: {}, type: "WorkspaceDirectory" },
    },
    root: "directory",
  },
  viewId: "view_one",
};
const clientFor = (
  value: unknown,
  capture?: (payload: unknown, signal?: AbortSignal) => void,
) =>
  createLocalNodeClient({
    request: (envelope, options) =>
      Effect.runPromise(
        Effect.sync(() => {
          capture?.(envelope.payload, options?.signal);
          return {
            correlationId: envelope.messageId,
            kind: "response",
            messageId: "response_one",
            payload: { ok: true, result: value },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          };
        }),
      ),
  });

void test("presentation SDK preserves exact inputs, output and cancellation", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const controller = new AbortController();
      const captured: unknown[] = [];
      const client = clientFor(result, (payload, signal) => {
        captured.push(payload);
        assert.equal(signal, controller.signal);
      });
      const output = yield* Effect.tryPromise(() =>
        client.showWorkspaceDirectory(parameters, {
          messageId: "request_one",
          signal: controller.signal,
        }),
      );
      assert.deepEqual(output, result);
      assert.deepEqual(captured, [{ method: result.method, parameters }]);
    }),
  ));
void test("presentation SDK rejects wrong generation, view, unknown components and fabricated authority", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        [
          { ...result, catalogDigest: "sha256:" + "0".repeat(64) },
          { ...result, generation: 3 },
          { ...result, viewId: "view_other" },
          { ...result, authority: "user" },
          {
            ...result,
            spec: {
              ...result.spec,
              elements: {
                directory: { children: [], props: {}, type: "Unknown" },
              },
            },
          },
        ],
        (value) =>
          Effect.gen(function* () {
            const outcome = yield* Effect.tryPromise(() =>
              clientFor(value).showWorkspaceDirectory(parameters, {
                messageId: "request_one",
              }),
            ).pipe(Effect.result);
            assert.equal(outcome._tag, "Failure");
          }),
      );
    }),
  ));
void test("presentation SDK keeps original correlation after caller mutation", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const input = {
        ...parameters,
        generation: 2,
        page: { limit: 1 },
        viewId: "view_one",
      };
      const client = clientFor(result, () => {
        input.generation = 3;
        input.viewId = "view_other";
        input.page.limit = 100;
      });
      const output = yield* Effect.tryPromise(() =>
        client.showWorkspaceDirectory(input, { messageId: "request_one" }),
      );
      assert.deepEqual(output, result);
    }),
  ));

void test("presentation SDK does not accept a response matching mutated inputs", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const input = { ...parameters, page: { limit: 1 }, viewId: "view_one" };
      const client = clientFor({ ...result, viewId: "view_other" }, () => {
        input.viewId = "view_other";
      });
      const outcome = yield* Effect.tryPromise(() =>
        client.showWorkspaceDirectory(input, { messageId: "request_one" }),
      ).pipe(Effect.result);
      assert.equal(outcome._tag, "Failure");
    }),
  ));

void test("presentation SDK snapshots the nested page bound", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const input = { ...parameters, page: { limit: 1 } };
      const items = ["container_one", "container_two"].map((id) => ({
        createdAt: "2026-09-20T00:00:00.000Z",
        id,
        name: id,
        revision: "1",
        schemaVersion: "maia.container/v1",
        updatedAt: "2026-09-20T00:00:00.000Z",
      }));
      const client = clientFor(
        {
          ...result,
          resources: { items, method: "container.list" },
          spec: {
            elements: {
              directory: {
                children: ["workspace_0", "workspace_1"],
                props: {},
                type: "WorkspaceDirectory",
              },
              ...Object.fromEntries(
                items.map((item, index) => [
                  `workspace_${String(index)}`,
                  {
                    children: [],
                    props: { containerId: item.id, revision: item.revision },
                    type: "WorkspaceReference",
                  },
                ]),
              ),
            },
            root: "directory",
          },
        },
        () => {
          input.page.limit = 2;
        },
      );
      const error = yield* Effect.tryPromise({
        catch: (cause) => cause,
        try: () =>
          client.showWorkspaceDirectory(input, { messageId: "request_one" }),
      }).pipe(Effect.flip);
      assert.ok(error instanceof MaiaClientError);
      assert.equal(error.code, "invalid_response");
    }),
  ));

void test("presentation SDK rejects invalid input before transport", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let calls = 0;
      const client = clientFor(result, () => {
        calls += 1;
      });
      const error = yield* Effect.tryPromise({
        catch: (cause) => cause,
        try: () =>
          client.showWorkspaceDirectory(
            { ...parameters, page: { limit: 101 } },
            { messageId: "request_one" },
          ),
      }).pipe(Effect.flip);
      assert.ok(error instanceof MaiaClientError);
      assert.equal(error.code, "invalid_request");
      assert.equal(calls, 0);
    }),
  ));

void test("presentation catalog uses the ordinary validated SDK boundary", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const catalog = {
        actions: [],
        authority: "operator-local",
        catalogDigest: PRESENTATION_CATALOG_DIGEST,
        catalogVersion: PRESENTATION_CATALOG_VERSION,
        components: ["WorkspaceDirectory", "WorkspaceReference"],
        method: "presentation.catalog.show",
        releaseQualified: false,
      };
      const output = yield* Effect.tryPromise(() =>
        clientFor(catalog).showPresentationCatalog(
          {},
          { messageId: "request_catalog" },
        ),
      );
      assert.deepEqual(output, catalog);
    }),
  ));
