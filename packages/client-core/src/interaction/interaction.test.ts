import assert from "node:assert/strict";
import test from "node:test";

import { createLocalNodeClient, MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { Deferred, Effect, Fiber } from "effect";

import {
  InteractionApi,
  makeInteractionLayer,
  unavailableInteractionLayer,
} from "./interaction.js";

const nil = JSON.parse("null") as null;
const digest = `sha256:${"a".repeat(64)}`;
const at = "2026-09-19T10:00:00.000Z";
const answeredAt = "2026-09-19T10:01:00.000Z";
const target = { projectId: "project_01", sessionId: "session_01" };
const question = {
  ...target,
  activationId: nil,
  answeredAt: nil,
  answerSchemaDigest: digest,
  body: "Literal <script>data</script>\nSecond line",
  createdAt: at,
  expiresAt: nil,
  interactionId: "interaction_01",
  kind: "question",
  lifecycleStatus: "pending",
  origin: { kind: "external-cli" },
  requestingActorId: "actor_01",
  revision: "1",
  schemaVersion: "maia.interaction/v1",
  subject: "Updates",
  wakeDisposition: "record-only",
} as const;
const input = {
  answer: { kind: "text", value: "Decisions only" },
  commandId: "command_01",
  expectedRevision: "1",
  interactionId: question.interactionId,
} as const;
const page = { ...target, items: [question], method: "interaction.list" };
const show = { interaction: question, method: "interaction.show" };
const answered = {
  ...question,
  answer: input.answer,
  answeredAt,
  lifecycleStatus: "answered",
  respondingActorId: "actor_01",
  responseDigest: digest,
  revision: "2",
};
const response = {
  actorId: "actor_01",
  commandId: input.commandId,
  delivery: "new",
  expectedRevision: "1",
  inputDigest: digest,
  interaction: answered,
  method: "interaction.respond",
  receipt: {
    actorId: "actor_01",
    aggregateRevision: "2",
    commandId: input.commandId,
    createdAt: answeredAt,
    eventCursor: "1",
    method: "interaction.respond",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: question.interactionId, type: "interaction" },
    updatedAt: answeredAt,
  },
};
const envelope = (messageId: string, result: unknown) => ({
  correlationId: messageId,
  kind: "response",
  messageId: "response_01",
  payload: { ok: true, result },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});
const layer = (respond: (method: string) => unknown, calls: string[] = []) =>
  makeInteractionLayer({
    client: createLocalNodeClient({
      request: (request) =>
        Effect.runPromise(
          Effect.sync(() => {
            assert.ok(
              request.payload !== null && typeof request.payload === "object",
            );
            const method = Reflect.get(request.payload, "method") as string;
            calls.push(method);
            if (method === "interaction.list")
              assert.equal(
                Reflect.get(request.payload, "parameters")?.limit,
                8,
              );
            return envelope(request.messageId, respond(method));
          }),
        ),
    }),
    identifier: Effect.succeed("request_01"),
  });
void test("interaction reads are bounded, literal and authority-free SDK projections", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const api = yield* InteractionApi;
      assert.deepEqual((yield* api.list(target)).items, [question]);
      assert.deepEqual(
        (yield* api.show(target, question.interactionId)).interaction,
        question,
      );
    }).pipe(
      Effect.provide(
        layer((method) => (method === "interaction.list" ? page : show)),
      ),
    ),
  ));
void test("respond verifies immutable Project/Session scope before sending an answer", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: string[] = [];
      const error = yield* Effect.gen(function* () {
        const api = yield* InteractionApi;
        return yield* Effect.flip(api.respond(target, input));
      }).pipe(
        Effect.provide(
          layer(
            (method) =>
              method === "interaction.show"
                ? {
                    ...show,
                    interaction: { ...question, projectId: "project_other" },
                  }
                : response,
            calls,
          ),
        ),
      );
      assert.equal(error.reason, "stale");
      assert.deepEqual(calls, ["interaction.show"]);
    }),
  ));
void test("an unverified mutation acknowledgement stays unknown without retry or a changed key", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: string[] = [];
      const error = yield* Effect.gen(function* () {
        const api = yield* InteractionApi;
        return yield* Effect.flip(api.respond(target, input));
      }).pipe(
        Effect.provide(
          layer(
            (method) =>
              method === "interaction.show"
                ? show
                : {
                    ...response,
                    interaction: { ...answered, projectId: "project_other" },
                  },
            calls,
          ),
        ),
      );
      assert.equal(error.reason, "outcome_unknown");
      assert.deepEqual(calls, ["interaction.show", "interaction.respond"]);
      assert.equal(error.message.includes(input.answer.value), false);
    }),
  ));
void test("authoritative rejection frames remain known misses, not unknown commits", () =>
  Effect.runPromise(
    Effect.forEach(
      [
        ["frame_invalid", "invalid"],
        ["storage_conflict", "stale"],
        ["interaction_expired", "expired"],
        ["command_not_implemented", "unavailable"],
      ] as const,
      ([code, reason]) =>
        Effect.gen(function* () {
          const client = createLocalNodeClient({
            request: (request) =>
              Effect.runPromise(
                Effect.succeed(
                  Reflect.get(request.payload as object, "method") ===
                    "interaction.show"
                    ? envelope(request.messageId, show)
                    : {
                        ...envelope(request.messageId, {}),
                        payload: {
                          error: {
                            code,
                            message: "Known fixture rejection",
                            retryable: false,
                          },
                          ok: false,
                        },
                      },
                ),
              ),
          });
          const error = yield* Effect.gen(function* () {
            const api = yield* InteractionApi;
            return yield* Effect.flip(api.respond(target, input));
          }).pipe(
            Effect.provide(
              makeInteractionLayer({
                client,
                identifier: Effect.succeed("request_known_rejection"),
              }),
            ),
          );
          assert.equal(error.reason, reason);
        }),
      { discard: true },
    ),
  ));

void test("unavailable interactions fail closed", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const api = yield* InteractionApi;
      assert.equal(
        (yield* Effect.flip(api.list(target))).reason,
        "unavailable",
      );
      assert.equal(
        (yield* Effect.flip(api.show(target, question.interactionId))).reason,
        "unavailable",
      );
      assert.equal(
        (yield* Effect.flip(api.respond(target, input))).reason,
        "unavailable",
      );
    }).pipe(Effect.provide(unavailableInteractionLayer)),
  ));
void test("interaction view interruption reaches the SDK AbortSignal", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const entered = yield* Deferred.make<boolean>();
      let signal: AbortSignal | undefined;
      const pending = makeInteractionLayer({
        client: createLocalNodeClient({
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
        identifier: Effect.succeed("request_pending"),
      });
      const fiber = yield* Effect.forkChild(
        Effect.gen(function* () {
          const api = yield* InteractionApi;
          return yield* api.list(target);
        }).pipe(Effect.provide(pending)),
      );
      yield* Deferred.await(entered);
      yield* Fiber.interrupt(fiber);
      assert.equal(signal?.aborted, true);
    }),
  ));
