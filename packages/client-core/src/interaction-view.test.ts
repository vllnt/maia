import assert from "node:assert/strict";
import test from "node:test";

import {
  type InteractionRespondParameters,
  interactionRespondResultSchema,
  interactionSchema,
} from "@maiaos/sdk";
import { Deferred, Effect, Exit, Fiber, Layer, Ref, Scope } from "effect";
import { TestClock } from "effect/testing";

import {
  InteractionApi,
  InteractionError,
  type InteractionService,
} from "./interaction.js";
import {
  type InteractionViewState,
  makeInteractionOwner,
} from "./interaction-view.js";

const observe = (state: InteractionViewState) => {
  assert.ok(state.recovery.length <= 8);
};

const nil = JSON.parse("null") as null;
const target = { projectId: "project_01", sessionId: "session_01" };
const question = interactionSchema.parse({
  ...target,
  activationId: nil,
  answeredAt: nil,
  answerSchemaDigest: `sha256:${"a".repeat(64)}`,
  body: "Record data, not permission.",
  createdAt: "2026-09-19T10:00:00.000Z",
  expiresAt: nil,
  interactionId: "interaction_01",
  kind: "selection",
  lifecycleStatus: "pending",
  options: [
    { label: "Yes", optionId: "yes" },
    { label: "No", optionId: "no" },
  ],
  origin: { kind: "external-cli" },
  requestingActorId: "actor_01",
  revision: "1",
  schemaVersion: "maia.interaction/v1",
  subject: "Progress updates?",
  wakeDisposition: "record-only",
});
const step = <TValue, TError, TContext>(
  effect: Effect.Effect<TValue, TError, TContext>,
) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(effect);
    yield* TestClock.adjust("250 millis");
    return yield* Fiber.join(fiber);
  });
const fixture = Effect.gen(function* () {
  const calls = yield* Ref.make<readonly InteractionRespondParameters[]>([]);
  const ids = yield* Ref.make(0);
  const service: InteractionService = {
    list: (scope) =>
      Effect.succeed({
        ...scope,
        items: scope.sessionId === target.sessionId ? [question] : [],
        method: "interaction.list",
      }),
    newCommandId: Ref.updateAndGet(ids, (n) => n + 1).pipe(
      Effect.map((n) => `command_${String(n)}`),
    ),
    respond: (_scope, input) =>
      Ref.update(calls, (items) => [...items, input]).pipe(
        Effect.andThen(Effect.fail(new InteractionError("outcome_unknown"))),
      ),
    show: () =>
      Effect.succeed({ interaction: question, method: "interaction.show" }),
  };
  return { calls, ids, service };
});
const run = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, Scope.Scope>,
) =>
  Effect.runPromise(
    effect.pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );
void test("unknown answer survives A-to-B-to-A with exact frozen input and key, never automatic retry", () =>
  run(
    Effect.gen(function* () {
      const { calls, ids, service } = yield* fixture;
      const owner = yield* makeInteractionOwner.pipe(
        Effect.provide(Layer.succeed(InteractionApi, service)),
      );
      const scope = yield* Scope.fork(yield* Effect.scope);
      const a = yield* owner.open(target, observe).pipe(Scope.provide(scope));
      yield* step(a.refresh());
      const options = ["yes"];
      yield* step(
        a.submit(question.interactionId, {
          kind: "selection",
          optionIds: options,
        }),
      );
      assert.equal((yield* a.read).error, "outcome_unknown");
      options[0] = "no";
      yield* step(
        a.submit(question.interactionId, {
          kind: "selection",
          optionIds: ["no"],
        }),
      );
      assert.equal((yield* Ref.get(calls)).length, 1);
      yield* Scope.close(scope, Exit.void);
      yield* a.refresh();
      const b = yield* owner.open(
        { ...target, sessionId: "session_other" },
        observe,
      );
      yield* step(b.refresh());
      assert.deepEqual((yield* b.read).recovery, []);
      const returned = yield* owner.open(target, observe);
      yield* step(returned.refresh());
      assert.deepEqual((yield* returned.read).recovery, [
        { commandId: "command_1", interactionId: question.interactionId },
      ]);
      assert.equal((yield* Ref.get(calls)).length, 1);
      yield* step(returned.retry(question.interactionId));
      const recorded = yield* Ref.get(calls);
      assert.equal(recorded.length, 2);
      assert.deepEqual(recorded[0], recorded[1]);
      assert.deepEqual(recorded[1]?.answer, {
        kind: "selection",
        optionIds: ["yes"],
      });
      assert.equal(yield* Ref.get(ids), 1);
    }),
  ));
void test("scope closure interrupts admitted work and suppresses stale callbacks", () =>
  run(
    Effect.gen(function* () {
      const { service } = yield* fixture;
      const entered = yield* Deferred.make<boolean>();
      const cancelled = yield* Ref.make(false);
      const frames = yield* Ref.make(0);
      const blocked = {
        ...service,
        list: () =>
          Deferred.succeed(entered, true).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Ref.set(cancelled, true)),
          ),
      };
      const owner = yield* makeInteractionOwner.pipe(
        Effect.provideService(InteractionApi, blocked),
      );
      const scope = yield* Scope.fork(yield* Effect.scope);
      const view = yield* owner
        .open(target, () => {
          Effect.runSync(Ref.update(frames, (count) => count + 1));
        })
        .pipe(Scope.provide(scope));
      view.run(view.refresh());
      yield* TestClock.adjust("250 millis");
      yield* Deferred.await(entered);
      yield* Scope.close(scope, Exit.void);
      assert.equal(yield* Ref.get(cancelled), true);
      const count = yield* Ref.get(frames);
      yield* view.refresh();
      assert.equal(yield* Ref.get(frames), count);
    }),
  ));
void test("admission drops duplicate refreshes instead of building a queue", () =>
  run(
    Effect.gen(function* () {
      const { service } = yield* fixture;
      const calls = yield* Ref.make(0);
      const owner = yield* makeInteractionOwner.pipe(
        Effect.provideService(InteractionApi, {
          ...service,
          list: (scope, cursor) =>
            Ref.update(calls, (n) => n + 1).pipe(
              Effect.andThen(service.list(scope, cursor)),
            ),
        }),
      );
      const view = yield* owner.open(target, observe);
      const first = yield* Effect.forkChild(view.refresh());
      yield* TestClock.adjust("100 millis");
      yield* view.refresh();
      assert.equal(yield* Ref.get(calls), 0);
      yield* TestClock.adjust("150 millis");
      yield* Fiber.join(first);
      assert.equal(yield* Ref.get(calls), 1);
    }),
  ));
void test("frozen choices, current loaded record and recovery scope are checked before dispatch", () =>
  run(
    Effect.gen(function* () {
      const { calls, ids, service } = yield* fixture;
      const owner = yield* makeInteractionOwner.pipe(
        Effect.provideService(InteractionApi, service),
      );
      const view = yield* owner.open(target, observe);
      yield* step(
        view.submit(question.interactionId, {
          kind: "selection",
          optionIds: ["yes"],
        }),
      );
      assert.equal((yield* view.read).error, "stale");
      yield* step(view.refresh());
      yield* step(
        view.submit(question.interactionId, {
          kind: "selection",
          optionIds: ["unknown"],
        }),
      );
      assert.equal((yield* view.read).error, "invalid");
      yield* step(view.retry("interaction_other"));
      assert.equal((yield* view.read).error, "stale");
      assert.equal((yield* Ref.get(calls)).length, 0);
      assert.equal(yield* Ref.get(ids), 0);
    }),
  ));

void test("accepted answers update the safe page and cannot regress when another record opens", () =>
  run(
    Effect.gen(function* () {
      const { ids, service } = yield* fixture;
      const other = { ...question, interactionId: "interaction_other" };
      const at = "2026-09-19T10:01:00.000Z";
      const accepted: InteractionService = {
        ...service,
        list: () =>
          Effect.succeed({
            ...target,
            items: [question, other],
            method: "interaction.list",
          }),
        respond: (_target, input) =>
          Effect.sync(() =>
            interactionRespondResultSchema.parse({
              actorId: "actor_01",
              commandId: input.commandId,
              delivery: "new",
              expectedRevision: input.expectedRevision,
              inputDigest: question.answerSchemaDigest,
              interaction: {
                ...question,
                answer: input.answer,
                answeredAt: at,
                lifecycleStatus: "answered",
                respondingActorId: "actor_01",
                responseDigest: question.answerSchemaDigest,
                revision: "2",
              },
              method: "interaction.respond",
              receipt: {
                actorId: "actor_01",
                aggregateRevision: "2",
                commandId: input.commandId,
                createdAt: at,
                eventCursor: "1",
                method: "interaction.respond",
                receiptId: "receipt_01",
                schemaVersion: 1,
                state: "succeeded",
                target: { id: question.interactionId, type: "interaction" },
                updatedAt: at,
              },
            }),
          ),
        show: () =>
          Effect.succeed({ interaction: other, method: "interaction.show" }),
      };
      const owner = yield* makeInteractionOwner.pipe(
        Effect.provideService(InteractionApi, accepted),
      );
      const view = yield* owner.open(target, observe);
      yield* step(view.refresh());
      yield* step(
        view.submit(question.interactionId, {
          kind: "selection",
          optionIds: ["yes"],
        }),
      );
      assert.deepEqual((yield* view.read).recovery, []);
      yield* step(view.show(other.interactionId));
      const updated = (yield* view.read).page?.items[0];
      assert.equal(updated?.lifecycleStatus, "answered");
      assert.equal(updated?.revision, "2");
      assert.equal(Object.hasOwn(updated ?? {}, "answer"), false);
      yield* step(
        view.submit(question.interactionId, {
          kind: "selection",
          optionIds: ["no"],
        }),
      );
      assert.equal((yield* view.read).error, "stale");
      assert.equal(yield* Ref.get(ids), 1);
    }),
  ));
