import assert from "node:assert/strict";
import test from "node:test";

import {
  createLocalNodeClient,
  MAIA_PROTOCOL_VERSION,
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "@maiaos/sdk";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import {
  makePresentationLayer,
  PresentationApi,
  unavailablePresentationLayer,
} from "./service.js";

const catalog = {
  actions: [],
  authority: "operator-local",
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  components: [
    "WorkspaceDirectory",
    "WorkspaceReference",
    "ProjectList",
    "ProjectReference",
  ],
  method: "presentation.catalog.show",
  releaseQualified: false,
};
const input = { generation: 1, viewId: "view_one" };
const result = {
  authority: "operator-local",
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  ...input,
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
};
const layer = (
  respond: (method: string, parameters: unknown) => unknown,
  calls: string[],
) =>
  makePresentationLayer({
    client: createLocalNodeClient({
      request: (envelope) =>
        Effect.runPromise(
          Effect.sync(() => {
            assert.ok(
              envelope.payload !== null && typeof envelope.payload === "object",
            );
            const method = Reflect.get(envelope.payload, "method") as string;
            calls.push(method);
            return {
              correlationId: envelope.messageId,
              kind: "response",
              messageId: "response_one",
              payload: {
                ok: true,
                result: respond(
                  method,
                  Reflect.get(envelope.payload, "parameters"),
                ),
              },
              protocolVersion: MAIA_PROTOCOL_VERSION,
            };
          }),
        ),
    }),
    identifier: Effect.succeed("request_one"),
  });
void test("directory negotiates its exact catalog before bounded SDK data access", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const api = yield* PresentationApi;
      const request = { ...input };
      const pending = api.directory(request);
      request.viewId = "view_mutated";
      assert.deepEqual(yield* pending, result);
    }).pipe(
      Effect.provide(
        layer((method, parameters) => {
          if (method === "presentation.catalog.show") return catalog;
          assert.deepEqual(parameters, {
            ...input,
            catalogDigest: PRESENTATION_CATALOG_DIGEST,
            catalogVersion: PRESENTATION_CATALOG_VERSION,
            page: { limit: 20 },
          });
          return result;
        }, []),
      ),
    ),
  ));
void test("catalog mismatch prevents directory access and invalid input prevents all access", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: string[] = [];
      yield* Effect.gen(function* () {
        const api = yield* PresentationApi;
        assert.equal(
          (yield* Effect.flip(api.directory({ ...input, generation: -1 })))
            .reason,
          "invalid",
        );
        assert.deepEqual(calls, []);
        assert.equal(
          (yield* Effect.flip(api.directory(input))).reason,
          "invalid",
        );
        assert.deepEqual(calls, ["presentation.catalog.show"]);
      }).pipe(
        Effect.provide(
          layer(() => ({ ...catalog, catalogVersion: "unknown" }), calls),
        ),
      );
    }),
  ));
void test("unavailable platforms do not fabricate a directory", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const api = yield* PresentationApi;
      assert.equal(
        (yield* Effect.flip(api.directory(input))).reason,
        "unavailable",
      );
    }).pipe(Effect.provide(unavailablePresentationLayer)),
  ));
void test("interruption and the deterministic total deadline abort the SDK boundary", () =>
  Effect.runPromise(
    Effect.forEach([false, true], (timeout) =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<AbortSignal>();
        const client = createLocalNodeClient({
          request: (_envelope, options) =>
            Effect.runPromise(
              Effect.gen(function* () {
                assert.ok(options?.signal);
                yield* Deferred.succeed(started, options.signal);
                return yield* Effect.never;
              }),
              { signal: options?.signal },
            ),
        });
        const request = Effect.gen(function* () {
          const api = yield* PresentationApi;
          return yield* api.directory(input);
        }).pipe(
          Effect.provide(
            makePresentationLayer({
              client,
              identifier: Effect.succeed("request_one"),
            }),
          ),
        );
        const fiber = yield* Effect.forkChild(request.pipe(Effect.result));
        const signal = yield* Deferred.await(started);
        if (timeout) {
          yield* TestClock.adjust("5500 millis");
          const outcome = yield* Fiber.join(fiber);
          assert.equal(outcome._tag, "Failure");
          if (outcome._tag === "Failure")
            assert.equal(outcome.failure.reason, "offline");
        } else yield* Fiber.interrupt(fiber);
        assert.equal(signal.aborted, true);
      }),
    ).pipe(Effect.asVoid, Effect.provide(TestClock.layer())),
  ));
