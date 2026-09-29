import assert from "node:assert/strict";
import test from "node:test";

import { interactionSchema } from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import {
  InteractionError,
  type InteractionErrorReason,
  type InteractionService,
} from "./interaction.js";
import { makeInteractionRecovery } from "./interaction-recovery.js";

const target = { projectId: "project_01", sessionId: "session_01" };
const nil = JSON.parse("null") as null;
const question = interactionSchema.parse({
  ...target,
  activationId: nil,
  answeredAt: nil,
  answerSchemaDigest: `sha256:${"a".repeat(64)}`,
  body: "Record only",
  createdAt: "2026-09-19T10:00:00.000Z",
  expiresAt: nil,
  interactionId: "interaction_01",
  kind: "question",
  lifecycleStatus: "pending",
  origin: { kind: "external-cli" },
  requestingActorId: "actor_01",
  revision: "1",
  schemaVersion: "maia.interaction/v1",
  subject: "Fixture",
  wakeDisposition: "record-only",
});
const answer = { kind: "text", value: "Literal answer" } as const;
const fixture = Effect.gen(function* () {
  const ids = yield* Ref.make(0);
  const reason = yield* Ref.make<InteractionErrorReason>("stale");
  const calls = yield* Ref.make<string[]>([]);
  const api: InteractionService = {
    list: () =>
      Effect.succeed({
        ...target,
        items: [question],
        method: "interaction.list",
      }),
    newCommandId: Ref.updateAndGet(ids, (n) => n + 1).pipe(
      Effect.map((n) => `command_${String(n)}`),
    ),
    respond: (_target, input) =>
      Ref.update(calls, (items) => [...items, input.commandId]).pipe(
        Effect.andThen(Ref.get(reason)),
        Effect.flatMap((value) => Effect.fail(new InteractionError(value))),
      ),
    show: () =>
      Effect.succeed({ interaction: question, method: "interaction.show" }),
  };
  const recovery = yield* makeInteractionRecovery(api);
  return { calls, ids, reason, recovery };
});
void test("known first-attempt misses release slots instead of looping stale CAS or expiry", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { ids, reason, recovery } = yield* fixture;
      yield* Effect.forEach(
        [
          "stale",
          "expired",
          "denied",
          "invalid",
          "saturated",
          "offline",
          "unavailable",
        ] as const,
        (value) =>
          Effect.gen(function* () {
            yield* Ref.set(reason, value);
            assert.equal(
              (yield* Effect.flip(recovery.submit(target, question, answer)))
                .reason,
              value,
            );
            assert.deepEqual(yield* recovery.entries(target), []);
            assert.equal(
              (yield* Effect.flip(
                recovery.retry(target, question.interactionId),
              )).reason,
              "stale",
            );
          }),
      );
      assert.equal(yield* Ref.get(ids), 7);
    }),
  ));
void test("a later denial cannot erase an earlier unknown outcome or replace its command", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { calls, ids, reason, recovery } = yield* fixture;
      yield* Ref.set(reason, "outcome_unknown");
      yield* Effect.flip(recovery.submit(target, question, answer));
      const original = yield* recovery.entries(target);
      yield* Effect.forEach(
        ["denied", "stale", "expired", "invalid", "offline"] as const,
        (value) =>
          Effect.gen(function* () {
            yield* Ref.set(reason, value);
            assert.equal(
              (yield* Effect.flip(
                recovery.retry(target, question.interactionId),
              )).reason,
              value,
            );
            assert.deepEqual(yield* recovery.entries(target), original);
          }),
      );
      assert.equal(
        (yield* Effect.flip(
          recovery.submit(target, question, { kind: "text", value: "Changed" }),
        )).reason,
        "outcome_unknown",
      );
      assert.equal(yield* Ref.get(ids), 1);
      assert.deepEqual(
        yield* Ref.get(calls),
        Array.from({ length: 6 }, () => "command_1"),
      );
    }),
  ));
