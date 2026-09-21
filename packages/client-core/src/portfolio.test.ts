import assert from "node:assert/strict";
import test from "node:test";

import { createLocalNodeClient, MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { Deferred, Effect, Fiber } from "effect";

import {
  makePortfolioService,
  PortfolioError,
  unavailablePortfolioService,
} from "./portfolio.js";

const at = "2026-08-21T00:00:00.000Z";
const container = {
  createdAt: at,
  id: "container_01",
  name: "Personal",
  revision: "1",
  schemaVersion: "maia.container/v1",
  updatedAt: at,
};
const project = { id: "project_01", name: "Notes", revision: "1" };
const target = {
  containerId: container.id,
  containerRevision: "1",
  projectId: project.id,
  projectRevision: "1",
};
const envelope = (messageId: string, result: unknown) => ({
  correlationId: messageId,
  kind: "response",
  messageId: "response_01",
  payload: { ok: true, result },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});
const service = (respond: (method: string) => unknown, calls: string[] = []) =>
  makePortfolioService(
    createLocalNodeClient({
      request: (request) =>
        Effect.runPromise(
          Effect.sync(() => {
            assert.ok(
              request.payload !== null && typeof request.payload === "object",
            );
            const method = Reflect.get(request.payload, "method") as string;
            calls.push(method);
            return envelope(request.messageId, respond(method));
          }),
        ),
    }),
  );
const show = { container, method: "container.show", projects: [project] };
const reason = (error: unknown, expected: string) =>
  error instanceof PortfolioError && error.reason === expected;
void test("empty portfolio and scoped bounded Session reads use only existing reads", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: string[] = [];
      const reads = service((method) => {
        if (method === "container.list") return { items: [], method };
        if (method === "container.show") return show;
        return { items: [], method, nextCursor: "0" };
      }, calls);
      assert.deepEqual((yield* reads.containers()).items, []);
      assert.deepEqual((yield* reads.sessions(target)).items, []);
      assert.deepEqual(calls, [
        "container.list",
        "container.show",
        "session.list",
        "container.show",
      ]);
    }),
  ));
void test("membership mismatch denies before reading Sessions", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: string[] = [];
      const result = yield* Effect.flip(
        service(() => ({ ...show, projects: [] }), calls).sessions(target),
      );
      assert.ok(reason(result, "scope_mismatch"));
      assert.deepEqual(calls, ["container.show"]);
    }),
  ));
void test("SDK rejects invalid, oversized, and wrong-scope container responses", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        [
          { items: [container], method: "container.list", secret: "forbidden" },
          {
            items: Array.from({ length: 21 }, (_, index) => ({
              ...container,
              id: `container_${String(index)}`,
            })),
            method: "container.list",
          },
        ],
        (result) =>
          Effect.gen(function* () {
            assert.ok(
              reason(
                yield* Effect.flip(service(() => result).containers()),
                "invalid_response",
              ),
            );
          }),
      );
      assert.ok(
        reason(
          yield* Effect.flip(
            service(() => ({
              ...show,
              container: { ...container, id: "container_other" },
            })).projects(container.id),
          ),
          "invalid_response",
        ),
      );
    }),
  ));
void test("unavailable platform fails closed without a scope or fixture", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      assert.ok(
        reason(
          yield* Effect.flip(unavailablePortfolioService.containers()),
          "unavailable",
        ),
      );
    }),
  ));
void test("interruption reaches the SDK signal", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const entered = yield* Deferred.make<boolean>();
      let signal: AbortSignal | undefined;
      const reads = makePortfolioService(
        createLocalNodeClient({
          request: (_request, options) =>
            Effect.runPromise(
              Effect.gen(function* () {
                signal = options?.signal;
                yield* Deferred.succeed(entered, true);
                return yield* Effect.never;
              }),
              { signal: options?.signal },
            ),
        }),
      );
      const fiber = yield* Effect.forkChild(reads.containers());
      yield* Deferred.await(entered);
      yield* Fiber.interrupt(fiber);
      assert.equal(signal?.aborted, true);
    }),
  ));
