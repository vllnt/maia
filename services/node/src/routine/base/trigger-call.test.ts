import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { RoutineTrigger, RoutineTriggerCall } from "@maiaos/protocol";
import { Effect, Logger, References } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { SecretStoreService } from "../../secret-store/index.js";
import {
  makeTriggerFixture,
  signingSecret,
  type TriggerOptions,
} from "../../testing/routine-trigger.js";
import { signBody } from "../../webhooks/index.js";

import {
  executeTriggerCall,
  isTriggerPeer,
  passesFilters,
} from "./trigger-call.js";

const START = "2026-11-21T10:00:00.000Z";
const actorId = "actor_local_user";
const opened = '{"action":"opened"}';
const openedFilter = [{ equals: "opened", path: "action" }];

const setup = (options: TriggerOptions = {}) =>
  TestClock.setTime(Date.parse(START)).pipe(
    Effect.andThen(makeTriggerFixture(options)),
  );

type Fixture = Effect.Success<ReturnType<typeof setup>>;

const nowSeconds = Effect.clockWith((clock) =>
  Effect.succeed(Math.floor(clock.currentTimeMillisUnsafe() / 1000)),
);

type Overrides = Partial<{
  [Key in Exclude<keyof RoutineTriggerCall, "body">]: RoutineTriggerCall[Key];
}> & { readonly body?: string; readonly sign?: string };

/** A call signed now with the trigger's secret; each override replaces a field as the transport would have read it. */
const callOf = (fixture: Fixture, overrides: Overrides = {}) =>
  Effect.gen(function* () {
    const {
      body: text = opened,
      sign = signingSecret,
      timestamp: given,
      ...rest
    } = overrides;
    const body = Buffer.from(text);
    const seconds = yield* nowSeconds;
    const timestamp = given ?? String(seconds);
    return {
      body,
      peer: "127.0.0.1",
      signature: signBody(sign, Number(timestamp), body),
      timestamp,
      triggerId: fixture.trigger.id,
      ...rest,
    };
  });

const send = (fixture: Fixture, overrides: Overrides = {}) =>
  callOf(fixture, overrides).pipe(
    Effect.flatMap((call) => executeTriggerCall(fixture.ingress, call)),
  );

const refusal = (fixture: Fixture, overrides: Overrides = {}) =>
  send(fixture, overrides).pipe(Effect.flip);

/** One refusal per override, in order, all on the same fixture. */
const refusals = (fixture: Fixture, overrides: readonly Overrides[]) =>
  Effect.forEach(overrides, (each) => refusal(fixture, each));

/** A body that differs per index, so each call earns its own signature. */
const numbered = (index: number): Overrides => ({
  body: `{"action":"opened","n":${String(index)}}`,
});

/** The same value once per attempt, so a list of refusals compares in one assertion. */
const repeated = <TValue>(value: TValue, times: number): TValue[] =>
  Array.from({ length: times }, () => value);

const count = (database: DatabaseSync, table: string): unknown =>
  database.prepare(`SELECT COUNT(*) AS value FROM ${table}`).get()?.value;

/** Everything a call may write: fires, call records, receipts and events. */
const written = (database: DatabaseSync) =>
  [
    "routine_fires",
    "routine_trigger_calls",
    "command_receipts",
    "domain_events",
  ].map((table) => count(database, table));

/** Marks every launching fire failed, as the launcher does once it has run, so the routine takes the next one. */
const settleFires = (database: DatabaseSync) => {
  database
    .prepare(
      `UPDATE routine_fires SET claimed_at = ?, outcome = 'failed',
         reason = 'launch_failed', updated_at = ? WHERE outcome = 'launching'`,
    )
    .run(START, START);
};

/** Sends a call, then settles its fire as the launcher would. */
const sendSettled = (fixture: Fixture, overrides: Overrides = {}) =>
  send(fixture, overrides).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        settleFires(fixture.database);
      }),
    ),
  );

/** A logger that keeps every message and its annotations as text. */
const captureLogs = (logs: string[]) =>
  Logger.make(({ fiber, message }) => {
    logs.push(
      JSON.stringify([message, fiber.getRef(References.CurrentLogAnnotations)]),
    );
  });

const tablesWithEvidence = [
  "routine_fires",
  "routine_trigger_calls",
  "routine_triggers",
  "command_receipts",
  "domain_events",
];

/** Every row of every table a call may touch, as text with bigints spelled out. */
const dumpTables = (database: DatabaseSync) =>
  tablesWithEvidence.map((table) =>
    JSON.stringify(
      database.prepare(`SELECT * FROM ${table}`).all(),
      (_key, value: unknown) =>
        typeof value === "bigint" ? value.toString() : value,
    ),
  );

const authenticationFailed = expect.objectContaining({
  code: "authentication_failed",
});

const outsidePeers = [
  "203.0.113.9",
  "8.8.8.8",
  "::1",
  "::ffff:127.0.0.1",
  "127.1",
  "localhost",
  "172.32.0.1",
  "",
];

describe("signed trigger calls", () => {
  it.effect("fires one Session's launch for a valid call, as the routine", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      const outcome = yield* send(fixture);
      expect(outcome).toMatchObject({ outcome: "fired" });
      expect(count(fixture.database, "routine_fires")).toBe(1);
      expect(
        fixture.database
          .prepare(
            "SELECT trigger_kind AS kind, outcome, claimed_at IS NULL AS unclaimed FROM routine_fires",
          )
          .get(),
      ).toEqual({ kind: "webhook", outcome: "launching", unclaimed: 1 });
      // The scheduler's claim hands the fire to the launcher, which runs it as the routine's own principal.
      const claims = yield* fixture.operations.claimDueRoutineFires(32);
      expect(claims.claimed).toEqual([
        expect.objectContaining({
          fireId: "fireId" in outcome ? outcome.fireId : "",
          routineId: fixture.routine.id,
          template: fixture.routine.template,
        }),
      ]);
      expect(
        (yield* fixture.operations.claimDueRoutineFires(32)).claimed,
      ).toEqual([]);
      expect(
        fixture.database
          .prepare(
            "SELECT payload_json AS payload FROM domain_events WHERE event_type = 'routine.fire.recorded'",
          )
          .all()
          .map((row): unknown => JSON.parse(String(row.payload))),
      ).toEqual([
        {
          fireId: "fireId" in outcome ? outcome.fireId : "",
          routineId: fixture.routine.id,
          triggerId: fixture.trigger.id,
          triggerKind: "webhook",
        },
      ]);
    }),
  );

  it.effect(
    "stays attached to a routine that moved and fires it in its new Project",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const { database, operations, routine, trigger } = fixture;
        database
          .prepare(
            `INSERT INTO projects(project_id, name, revision, created_at, updated_at, container_id)
             SELECT 'project_02', 'Sibling', 1, created_at, updated_at, container_id
             FROM projects WHERE project_id = 'project_01'`,
          )
          .run();
        const parameters = {
          commandId: "command_move",
          expectedRevision: routine.revision,
          projectId: "project_02",
          routineId: routine.id,
        };
        const previewed = yield* operations.executeRoutineRequest(actorId, {
          method: "routine.move.preview",
          parameters,
        });
        if (previewed.method !== "routine.move.preview") throw new Error("p");
        expect(previewed.moves).toEqual({ fires: 0, triggers: 1 });
        const { inputDigest, proof } = previewed;
        yield* operations.executeRoutineRequest(actorId, {
          method: "routine.move.confirm",
          parameters: { ...parameters, inputDigest, proof },
        });
        expect(
          database
            .prepare(
              "SELECT trigger_id AS id, routine_id AS routineId, state FROM routine_triggers",
            )
            .all(),
        ).toEqual([{ id: trigger.id, routineId: routine.id, state: "active" }]);
        expect(yield* send(fixture)).toMatchObject({ outcome: "fired" });
        expect((yield* operations.claimDueRoutineFires(32)).claimed).toEqual([
          expect.objectContaining({
            routineId: routine.id,
            template: { ...routine.template, projectId: "project_02" },
          }),
        ]);
      }),
  );

  it.effect("refuses a replay of a signed call and fires nothing more", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      const call = yield* callOf(fixture);
      yield* executeTriggerCall(fixture.ingress, call);
      settleFires(fixture.database);
      const before = written(fixture.database);
      const error = yield* executeTriggerCall(fixture.ingress, call).pipe(
        Effect.flip,
      );
      expect(error).toMatchObject({ code: "storage_conflict" });
      expect(written(fixture.database)).toEqual(before);
      // The same signed call under a fresh key fails too.
      const keyed = yield* executeTriggerCall(fixture.ingress, {
        ...call,
        idempotencyKey: "another-event",
      }).pipe(Effect.flip);
      expect(keyed).toMatchObject({ code: "storage_conflict" });
      expect(count(fixture.database, "routine_fires")).toBe(1);
    }),
  );

  it.effect(
    "keeps a signed call refused as a replay for its signed window and its key answered for a day, across later calls",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const first = yield* callOf(fixture, {
          ...numbered(1),
          idempotencyKey: "event-1",
        });
        const fired = yield* executeTriggerCall(fixture.ingress, first);
        expect(fired).toMatchObject({ outcome: "fired" });
        settleFires(fixture.database);
        // Each insert prunes old call rows, so the replay below needs a later call first.
        yield* TestClock.adjust("299 seconds");
        expect(yield* sendSettled(fixture, numbered(2))).toMatchObject({
          outcome: "fired",
        });
        // At 299 s the first call is inside its signed window, so the replay stays refused.
        const before = written(fixture.database);
        expect(
          yield* executeTriggerCall(fixture.ingress, first).pipe(Effect.flip),
        ).toMatchObject({
          code: "storage_conflict",
          message: "The trigger call repeats an earlier signed call.",
        });
        expect(written(fixture.database)).toEqual(before);
        expect(count(fixture.database, "routine_fires")).toBe(2);
        // 23 hours on, the signature has long expired, but its key is still inside the day.
        yield* TestClock.adjust("23 hours");
        expect(yield* sendSettled(fixture, numbered(3))).toMatchObject({
          outcome: "fired",
        });
        expect(
          yield* send(fixture, { ...numbered(1), idempotencyKey: "event-1" }),
        ).toEqual({
          fireId: "fireId" in fired ? fired.fireId : "",
          outcome: "duplicate",
        });
        expect(count(fixture.database, "routine_fires")).toBe(3);
      }),
  );

  it.effect("refuses a bad signature of every kind with nothing written", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      const before = written(fixture.database);
      const good = yield* callOf(fixture);
      const tampered = { ...good, body: Buffer.from('{"action":"closed"}') };
      const wrongSecret = yield* callOf(fixture, { sign: "W".repeat(40) });
      const bad = [
        tampered,
        wrongSecret,
        { ...good, signature: `v2=${good.signature?.slice(3)}` },
        { ...good, signature: good.signature?.toUpperCase() },
        { ...good, signature: good.signature?.slice(0, -2) },
        { ...good, signature: "" },
      ];
      const errors = yield* Effect.forEach(bad, (call) =>
        executeTriggerCall(fixture.ingress, call).pipe(Effect.flip),
      );
      expect(errors).toEqual(repeated(authenticationFailed, bad.length));
      expect(written(fixture.database)).toEqual(before);
    }),
  );

  it.effect(
    "refuses a caller outside loopback and the private network before it reads a secret",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const before = written(fixture.database);
        const errors = yield* refusals(
          fixture,
          outsidePeers.map((peer) => ({ peer })),
        );
        expect(errors).toEqual(
          repeated(authenticationFailed, outsidePeers.length),
        );
        expect(written(fixture.database)).toEqual(before);
        expect(fixture.reads.count).toBe(0);
        // The same call from loopback and from a private address succeeds.
        expect(yield* send(fixture)).toMatchObject({ outcome: "fired" });
        settleFires(fixture.database);
        expect(
          yield* send(fixture, {
            body: '{"action":"opened","n":1}',
            peer: "10.1.2.3",
          }),
        ).toMatchObject({ outcome: "fired" });
      }),
  );

  it.effect(
    "refuses a call over the rate cap, then serves again once the minute passes",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup({ ratePerMinute: 2 });
        const fired = yield* Effect.forEach([1, 2], (index) =>
          sendSettled(fixture, {
            body: `{"action":"opened","n":${String(index)}}`,
          }),
        );
        expect(fired).toMatchObject(repeated({ outcome: "fired" }, 2));
        const before = written(fixture.database);
        const error = yield* refusal(fixture, {
          body: '{"action":"opened","n":3}',
        });
        expect(error).toMatchObject({ code: "saturated", retryable: true });
        expect(written(fixture.database)).toEqual(before);
        expect(count(fixture.database, "routine_fires")).toBe(2);
        yield* TestClock.adjust("61 seconds");
        expect(
          yield* send(fixture, { body: '{"action":"opened","n":4}' }),
        ).toMatchObject({ outcome: "fired" });
        expect(count(fixture.database, "routine_fires")).toBe(3);
      }),
  );

  it.effect(
    "counts the cap over the whole last minute, not only the calls of one instant",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup({ ratePerMinute: 2 });
        expect(yield* sendSettled(fixture, numbered(1))).toMatchObject({
          outcome: "fired",
        });
        yield* TestClock.adjust("20 seconds");
        expect(yield* sendSettled(fixture, numbered(2))).toMatchObject({
          outcome: "fired",
        });
        // 40 s in, both calls are still inside the last minute.
        yield* TestClock.adjust("20 seconds");
        const before = written(fixture.database);
        expect(yield* refusal(fixture, numbered(3))).toMatchObject({
          code: "saturated",
          retryable: true,
        });
        expect(written(fixture.database)).toEqual(before);
        expect(count(fixture.database, "routine_fires")).toBe(2);
        // 61 s in, the first call has left the minute and the second has not: one slot is free.
        yield* TestClock.adjust("21 seconds");
        expect(yield* send(fixture, numbered(4))).toMatchObject({
          outcome: "fired",
        });
        expect(count(fixture.database, "routine_fires")).toBe(3);
      }),
  );

  it.effect(
    "ends the rate window at exactly one minute: a call 1 ms short of it still counts, a call at its edge does not",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup({ ratePerMinute: 1 });
        expect(yield* sendSettled(fixture, numbered(1))).toMatchObject({
          outcome: "fired",
        });
        yield* TestClock.adjust("59999 millis");
        const before = written(fixture.database);
        expect(yield* refusal(fixture, numbered(2))).toMatchObject({
          code: "saturated",
          retryable: true,
        });
        expect(written(fixture.database)).toEqual(before);
        yield* TestClock.adjust("1 millis");
        expect(yield* send(fixture, numbered(3))).toMatchObject({
          outcome: "fired",
        });
        expect(count(fixture.database, "routine_fires")).toBe(2);
      }),
  );

  it.effect(
    "counts filtered calls against the cap, so a flood of them is refused too",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup({
          filters: openedFilter,
          ratePerMinute: 2,
        });
        yield* Effect.forEach(
          [1, 2],
          (index) =>
            send(fixture, {
              body: `{"action":"closed","n":${String(index)}}`,
            }),
          { discard: true },
        );
        expect(
          yield* refusal(fixture, { body: '{"action":"closed","n":3}' }),
        ).toMatchObject({ code: "saturated" });
        expect(count(fixture.database, "routine_fires")).toBe(0);
      }),
  );

  it.effect(
    "fires nothing for a call no filter lets through, and remembers it",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup({ filters: openedFilter });
        const closed = yield* callOf(fixture, { body: '{"action":"closed"}' });
        expect(yield* executeTriggerCall(fixture.ingress, closed)).toEqual({
          outcome: "filtered",
        });
        expect(count(fixture.database, "routine_fires")).toBe(0);
        expect(
          fixture.database
            .prepare(
              "SELECT outcome, fire_id IS NULL AS unlinked FROM routine_trigger_calls",
            )
            .all(),
        ).toEqual([{ outcome: "filtered", unlinked: 1 }]);
        // A replay cannot turn the filtered call into a fire either.
        expect(
          yield* executeTriggerCall(fixture.ingress, closed).pipe(Effect.flip),
        ).toMatchObject({ code: "storage_conflict" });
        // A body that is not JSON passes no filter.
        expect(yield* send(fixture, { body: "not json" })).toEqual({
          outcome: "filtered",
        });
        expect(count(fixture.database, "routine_fires")).toBe(0);
        expect(yield* send(fixture)).toMatchObject({ outcome: "fired" });
      }),
  );

  it.effect(
    "answers a repeated idempotency key with the first call's outcome and fires once",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const first = yield* send(fixture, { idempotencyKey: "event-1" });
        expect(first).toMatchObject({ outcome: "fired" });
        yield* TestClock.adjust("2 seconds");
        settleFires(fixture.database);
        const before = written(fixture.database);
        // A fresh signature, so no replay, under the same key.
        const again = yield* send(fixture, { idempotencyKey: "event-1" });
        expect(again).toEqual({
          fireId: "fireId" in first ? first.fireId : "",
          outcome: "duplicate",
        });
        expect(written(fixture.database)).toEqual(before);
        expect(count(fixture.database, "routine_fires")).toBe(1);
      }),
  );

  it.effect(
    "refuses an unknown trigger, a disabled one, a missing secret and a missing store with nothing written",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const before = written(fixture.database);
        expect(
          yield* refusal(fixture, { triggerId: `trigger_${"0".repeat(32)}` }),
        ).toEqual(authenticationFailed);
        // Signed with an empty key, so a store that fell back to one would admit it.
        expect(
          yield* callOf(fixture, { sign: "" }).pipe(
            Effect.flatMap((call) =>
              executeTriggerCall(
                { ...fixture.ingress, secrets: undefined },
                call,
              ),
            ),
            Effect.flip,
          ),
        ).toEqual(authenticationFailed);
        expect(written(fixture.database)).toEqual(before);
        const off = yield* fixture.operations.executeRoutineRequest(actorId, {
          method: "routine.trigger.disable",
          parameters: {
            commandId: "command_off",
            expectedRevision: fixture.trigger.revision,
            triggerId: fixture.trigger.id,
          },
        });
        expect(off.method).toBe("routine.trigger.disable");
        const afterDisable = written(fixture.database);
        expect(yield* refusal(fixture)).toEqual(authenticationFailed);
        expect(written(fixture.database)).toEqual(afterDisable);
        const orphan = yield* setup({ withoutSecret: true });
        const orphanBefore = written(orphan.database);
        expect(yield* refusal(orphan)).toEqual(authenticationFailed);
        expect(yield* refusal(orphan, { sign: "" })).toEqual(
          authenticationFailed,
        );
        expect(written(orphan.database)).toEqual(orphanBefore);
      }),
  );

  it.effect(
    "refuses a stale, future, malformed or missing timestamp and signature header",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const before = written(fixture.database);
        const seconds = yield* nowSeconds;
        const timestamps = [
          String(seconds - 301),
          String(seconds + 301),
          "yesterday",
          "1e9",
          "-1",
          "",
          " ",
        ];
        const errors = yield* refusals(
          fixture,
          timestamps.map((timestamp) => ({ timestamp })),
        );
        expect(errors).toEqual(
          repeated(authenticationFailed, timestamps.length),
        );
        expect(yield* refusal(fixture, { signature: "" })).toEqual(
          authenticationFailed,
        );
        expect(written(fixture.database)).toEqual(before);
        // The edge of the tolerance is still served.
        expect(
          yield* send(fixture, { timestamp: String(seconds - 300) }),
        ).toMatchObject({ outcome: "fired" });
      }),
  );

  it.effect(
    "refuses a call whose routine cannot run, with nothing written",
    () =>
      Effect.gen(function* () {
        const busy = yield* setup();
        yield* send(busy);
        const busyBefore = written(busy.database);
        expect(
          yield* refusal(busy, { body: '{"action":"opened","n":2}' }),
        ).toMatchObject({ code: "routine_busy", retryable: true });
        expect(written(busy.database)).toEqual(busyBefore);
        settleFires(busy.database);
        const paused = yield* busy.operations.executeRoutineRequest(actorId, {
          method: "routine.pause",
          parameters: {
            commandId: "command_pause",
            expectedRevision: busy.routine.revision,
            routineId: busy.routine.id,
          },
        });
        expect(paused.method).toBe("routine.pause");
        const pausedBefore = written(busy.database);
        expect(
          yield* refusal(busy, { body: '{"action":"opened","n":3}' }),
        ).toMatchObject({ code: "routine_not_active" });
        expect(written(busy.database)).toEqual(pausedBefore);
      }),
  );

  it.effect(
    "refuses an oversized body or a malformed key before it reads a secret",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const before = written(fixture.database);
        expect(
          yield* refusal(fixture, { body: "x".repeat(64 * 1024 + 1) }),
        ).toMatchObject({ code: "frame_too_large" });
        const keys = ["", "a b", "k".repeat(129), "line\nbreak"];
        const errors = yield* refusals(
          fixture,
          keys.map((idempotencyKey) => ({ idempotencyKey })),
        );
        expect(errors).toMatchObject(
          repeated({ code: "frame_invalid" }, keys.length),
        );
        expect(fixture.reads.count).toBe(0);
        expect(written(fixture.database)).toEqual(before);
        // A body at the limit succeeds.
        expect(
          yield* send(fixture, { body: " ".repeat(64 * 1024) }),
        ).toMatchObject({ outcome: "fired" });
      }),
  );

  it.effect(
    "keeps the secret and every signature out of storage, events, errors and logs",
    () =>
      Effect.gen(function* () {
        const logs: string[] = [];
        const logger = captureLogs(logs);
        const fixture = yield* setup();
        const orphan = yield* setup({ withoutSecret: true });
        const calls = [
          { call: yield* callOf(fixture), target: fixture },
          {
            call: yield* callOf(fixture, {
              body: '{"action":"closed"}',
              sign: "W".repeat(40),
            }),
            target: fixture,
          },
          { call: yield* callOf(orphan), target: orphan },
        ];
        const outcomes = yield* Effect.forEach(calls, ({ call, target }) =>
          executeTriggerCall(target.ingress, call).pipe(
            Effect.provide(Logger.layer([logger])),
            Effect.exit,
          ),
        );
        const text = [
          JSON.stringify(outcomes),
          ...logs,
          ...[fixture.database, orphan.database].flatMap((database) =>
            dumpTables(database),
          ),
        ].join("\n");
        expect(text).not.toContain(signingSecret);
        expect(
          calls.some(({ call }) => text.includes(call.signature.slice(3))),
        ).toBe(false);
        expect(logs.length).toBeGreaterThan(0);
        expect(logs.join("\n")).toContain(orphan.trigger.id);
      }),
  );

  it.effect("fails closed when the secret store cannot read the secret", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      const failing: SecretStoreService = {
        ...fixture.secrets,
        get: () =>
          Effect.fail(
            makeNodeRuntimeError("storage_failed", "The secret is not stored."),
          ),
      };
      const call = yield* callOf(fixture);
      const before = written(fixture.database);
      expect(
        yield* executeTriggerCall(
          { operations: fixture.operations, secrets: failing },
          call,
        ).pipe(Effect.flip),
      ).toEqual(authenticationFailed);
      expect(written(fixture.database)).toEqual(before);
    }),
  );
});

const admittedPeers = [
  "127.0.0.1",
  "10.0.0.5",
  "100.64.1.2",
  "172.16.0.1",
  "172.31.255.255",
  "192.168.1.1",
];

const refusedPeers = [
  "",
  "8.8.8.8",
  "::1",
  "::ffff:127.0.0.1",
  "0177.0.0.1",
  "127.1",
  "172.32.0.1",
  "100.128.0.1",
  "192.169.0.1",
];

const filtersOf = (
  filters: readonly { equals: boolean | number | string; path: string }[],
) => ({ filters }) as Pick<RoutineTrigger, "filters">;

const nestedFilters = filtersOf([
  { equals: "merged", path: "pull_request.state" },
  { equals: 3, path: "count" },
  { equals: true, path: "flag" },
]);

/** Bodies as text, so the snake_case key stays data and not a property of the test's own objects. */
const mergedBody = '{"count":3,"flag":true,"pull_request":{"state":"merged"}}';

const mismatchingBodies = [
  '{"count":"3","flag":true,"pull_request":{"state":"merged"}}',
  '{"count":3,"flag":"true","pull_request":{"state":"merged"}}',
  '{"count":3,"flag":true,"pull_request":{"state":"open"}}',
  '{"count":3,"flag":true}',
  '{"count":3,"flag":true,"pull_request":"merged"}',
  "[1]",
  "{",
];

describe("trigger ingress rules", () => {
  it.each(admittedPeers)("admits the peer %j", (peer) => {
    expect(isTriggerPeer(peer)).toBe(true);
  });

  it.each(refusedPeers)("refuses the peer %j", (peer) => {
    expect(isTriggerPeer(peer)).toBe(false);
  });

  it("matches every body without filters and a JSON body on its own keys", () => {
    expect(passesFilters(filtersOf([]), Buffer.from([0, 1, 2]))).toBe(true);
    expect(passesFilters(nestedFilters, Buffer.from(mergedBody))).toBe(true);
  });

  it.each(mismatchingBodies)("matches no filter strictly on %s", (text) => {
    expect(passesFilters(nestedFilters, Buffer.from(text))).toBe(false);
  });

  it("never matches an inherited property", () => {
    // Inherited properties are not the sender's data.
    expect(
      passesFilters(
        filtersOf([{ equals: "Object", path: "constructor.name" }]),
        Buffer.from("{}"),
      ),
    ).toBe(false);
  });
});
