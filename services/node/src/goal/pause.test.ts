import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import {
  goalChangedSchema,
  sessionPauseConfirmResultSchema,
  sessionPausePreviewResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import { executeGoalRequest } from "./application.js";
import type { GoalRequest, GoalResult } from "./contract.js";
import {
  absent,
  insertSession,
  makeGoalTestStore,
  setGoal,
  showGoal,
  transitionGoal,
  updateGoal,
} from "./testing/store-fixture.js";

const START = Date.parse("2026-11-27T10:00:00.000Z");
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();

/** The parent agent `session_01` acts as through its own credential. */
const PARENT = "actor_session_01";

/**
 * `session_01` runs `session_02` as its child, and `session_03` stands
 * apart. `session_01` holds one queued turn, `session_02` one running and
 * one already interrupted, and `session_03` one queued.
 */
const seedTree = (database: DatabaseSync): void => {
  insertSession(database, "session_02");
  insertSession(database, "session_03");
  database.exec("PRAGMA foreign_keys = OFF");
  database.exec(`INSERT INTO session_lineage(session_id, role, parent_session_id, depth)
    VALUES ('session_01', 'orchestrator', NULL, 1),
      ('session_02', 'worker', 'session_01', 2),
      ('session_03', 'worker', NULL, 1)`);
  const turn = database.prepare(
    `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
       revision, session_revision, created_at, updated_at, runtime_turn_id)
     VALUES (?, ?, ?, ?, 'work', 1, 1, ?, ?, NULLIF(?, ''))`,
  );
  [
    ["turn_queued", "session_01", "queued", at(1), ""],
    ["turn_running", "session_02", "running", at(2), "runtime_running"],
    ["turn_ended", "session_02", "interrupted", at(0), "runtime_ended"],
    ["turn_apart", "session_03", "queued", at(3), ""],
  ].forEach(
    ([turnId = "", sessionId = "", state = "", created = "", runtime = ""]) => {
      turn.run(
        turnId,
        sessionId,
        `command_${turnId}`,
        state,
        created,
        created,
        runtime,
      );
    },
  );
  database.exec("PRAGMA foreign_keys = ON");
};

const OPEN_TURNS = [
  { sessionId: "session_01", turnId: "turn_queued" },
  { sessionId: "session_02", turnId: "turn_running" },
];

const setup = Effect.gen(function* () {
  yield* TestClock.setTime(START);
  const store = yield* makeGoalTestStore;
  seedTree(store.database);
  yield* store.run(setGoal({}));
  yield* store.run(
    setGoal({ commandId: "command_set_2", sessionId: "session_02" }),
  );
  return store;
});

type Store = Effect.Success<typeof setup>;

const previewOf = (input: {
  readonly commandId?: string;
  readonly expectedRevision?: string;
  readonly sessionId?: string;
}) =>
  ({
    method: "session.pause.preview",
    parameters: {
      commandId: input.commandId ?? "command_pause",
      expectedRevision: input.expectedRevision ?? "1",
      sessionId: input.sessionId ?? "session_01",
    },
  }) as const;

const preview = Effect.fn("preview")(function* (
  store: Store,
  input: Parameters<typeof previewOf>[0] = {},
) {
  const result = yield* store.run(previewOf(input));
  if (result.method !== "session.pause.preview")
    return yield* Effect.die("A pause preview was expected.");
  return result;
});

type Preview = Effect.Success<ReturnType<typeof preview>>;

/** The confirmation a person sends after reading the preview: the same command, revision, digest and proof. */
const confirmOf = (seen: Preview) =>
  ({
    method: "session.pause.confirm",
    parameters: {
      commandId: seen.commandId,
      expectedRevision: seen.expectedRevision,
      inputDigest: seen.inputDigest,
      proof: seen.proof,
      sessionId: seen.sessionId,
      validUntil: seen.validUntil,
    },
  }) as const;

const goalRow = (database: DatabaseSync, sessionId = "session_01") =>
  database
    .prepare(
      "SELECT revision, state, paused_by AS pausedBy FROM session_goals WHERE session_id = ?",
    )
    .get(sessionId);

const pauseReceipts = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT receipt_id AS receiptId FROM command_receipts WHERE method = 'session.pause.confirm'",
    )
    .all();

const goalChanges = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT payload_json AS payload FROM domain_events
       WHERE event_type = 'goal.changed' AND aggregate_id = 'session_01'
       ORDER BY event_id`,
    )
    .all()
    .map(({ payload }) => JSON.parse(String(payload)) as unknown);

const pausedGoal = (result: GoalResult) => {
  if (result.method !== "session.pause.confirm")
    throw new Error("A pause confirmation was expected.");
  return result;
};

describe("a pause preview", () => {
  it.effect(
    "names the goal and each open turn of the Session and its subtree, and persists nothing",
    () =>
      Effect.gen(function* () {
        const store = yield* setup;
        const seen = yield* preview(store);
        expect(sessionPausePreviewResultSchema.parse(seen)).toEqual(seen);
        expect(seen.turns).toEqual(OPEN_TURNS);
        expect(seen.goal).toMatchObject({ revision: "1", state: "active" });
        expect(seen.validUntil).toBe(at(30));
        expect(goalRow(store.database)).toEqual({
          pausedBy: absent,
          revision: 1,
          state: "active",
        });
        expect(pauseReceipts(store.database)).toEqual([]);
      }),
  );

  it.effect("refuses a goal revision the person did not read", () =>
    Effect.gen(function* () {
      const store = yield* setup;
      const error = yield* Effect.flip(
        store.run(previewOf({ expectedRevision: "2" })),
      );
      expect(error).toMatchObject({
        code: "storage_conflict",
        retryable: true,
      });
    }),
  );
});

describe("a pause confirmation", () => {
  it.effect("refuses a proof this Node never minted and pauses nothing", () =>
    Effect.gen(function* () {
      const store = yield* setup;
      const seen = yield* preview(store);
      const forged = { ...seen, proof: "A".repeat(43) };
      const tampered = { ...seen, inputDigest: "0".repeat(64) };
      const errors = yield* Effect.forEach([forged, tampered], (bad) =>
        Effect.flip(store.run(confirmOf(bad))),
      );
      errors.forEach((error) => {
        expect(error.code).toBe("storage_conflict");
      });
      expect(goalRow(store.database)).toMatchObject({
        pausedBy: absent,
        state: "active",
      });
      expect(pauseReceipts(store.database)).toEqual([]);
    }),
  );

  it.effect("refuses an expired preview and a goal that moved since it", () =>
    Effect.gen(function* () {
      const store = yield* setup;
      const seen = yield* preview(store);
      yield* TestClock.adjust("31 seconds");
      const expired = yield* Effect.flip(store.run(confirmOf(seen)));
      expect(expired.code).toBe("storage_conflict");
      const fresh = yield* preview(store, { commandId: "command_pause_2" });
      yield* store.run(updateGoal({}));
      const stale = yield* Effect.flip(store.run(confirmOf(fresh)));
      expect(stale).toMatchObject({
        code: "storage_conflict",
        retryable: true,
      });
      expect(goalRow(store.database)).toMatchObject({
        pausedBy: absent,
        state: "active",
      });
    }),
  );

  it.effect(
    "refuses a preview whose open turns changed before the confirmation",
    () =>
      Effect.gen(function* () {
        const store = yield* setup;
        const seen = yield* preview(store);
        store.database.exec(
          "UPDATE session_turns SET state = 'interrupted' WHERE turn_id = 'turn_running'",
        );
        const error = yield* Effect.flip(store.run(confirmOf(seen)));
        expect(error.code).toBe("storage_conflict");
        expect(pauseReceipts(store.database)).toEqual([]);
      }),
  );

  it.effect(
    "refuses an agent: a parent Session or any other actor neither previews nor confirms",
    () =>
      Effect.gen(function* () {
        const store = yield* setup;
        const seen = yield* preview(store);
        const asParent = (request: GoalRequest) =>
          store.operations.executeGoalRequest(PARENT, request, "session_01");
        const errors = yield* Effect.all([
          Effect.flip(asParent(previewOf({ sessionId: "session_02" }))),
          Effect.flip(asParent(confirmOf(seen))),
          Effect.flip(
            store.operations.executeGoalRequest("actor_bot_01", previewOf({})),
          ),
        ]);
        errors.forEach((error) => {
          expect(error.code).toBe("role_denied");
        });
        expect(pauseReceipts(store.database)).toEqual([]);
      }),
  );

  it.effect(
    "pauses the goal once, with its marker, one receipt and a goal.changed of ids and kinds; a retry returns that receipt",
    () =>
      Effect.gen(function* () {
        const store = yield* setup;
        const seen = yield* preview(store);
        const first = pausedGoal(yield* store.run(confirmOf(seen)));
        expect(sessionPauseConfirmResultSchema.parse(first)).toEqual(first);
        expect(first).toMatchObject({
          delivery: "new",
          goal: { pausedBy: "command_pause", revision: "2", state: "paused" },
          interrupted: OPEN_TURNS,
        });
        expect(goalRow(store.database)).toEqual({
          pausedBy: "command_pause",
          revision: 2,
          state: "paused",
        });
        const paused = goalChanges(store.database).at(-1);
        expect(goalChangedSchema.parse(paused)).toEqual(paused);
        expect(paused).toEqual({
          change: "transitioned",
          digest: seen.goal.digest,
          previousRevision: "1",
          revision: "2",
          sessionId: "session_01",
          state: "paused",
        });
        yield* TestClock.adjust("1 minute");
        const again = pausedGoal(yield* store.run(confirmOf(seen)));
        expect(again).toMatchObject({
          delivery: "duplicate",
          interrupted: OPEN_TURNS,
        });
        expect(again.receipt.receiptId).toBe(first.receipt.receiptId);
        expect(pauseReceipts(store.database)).toHaveLength(1);
        expect(goalChanges(store.database)).toHaveLength(2);
      }),
  );
});

/**
 * The turn layer as a pause meets it: an interrupt under a command ID records
 * the ID and stops the turn. `inFlight` leaves the turn running, as an
 * interrupt the executor has not acknowledged yet does; `failFirst` fails the
 * first one before it records anything.
 */
const makeInterrupts = (
  database: DatabaseSync,
  { failFirst = false, inFlight = false } = {},
) => {
  const calls: { readonly commandId: string; readonly turnId: string }[] = [];
  let failing = failFirst;
  const interruptTurn = (input: {
    readonly commandId: string;
    readonly turnId: string;
  }) =>
    Effect.suspend(() => {
      calls.push(input);
      if (failing) {
        failing = false;
        return Effect.fail(
          makeNodeRuntimeError(
            "outcome_unknown",
            "The executor did not answer.",
          ),
        );
      }
      database
        .prepare(
          "INSERT INTO turn_interrupts(command_id, phase, revision) VALUES (?, ?, 1)",
        )
        .run(input.commandId, inFlight ? "dispatching" : "settled");
      if (inFlight) return Effect.void;
      database
        .prepare(
          `UPDATE session_turns SET state = 'interrupted',
             runtime_turn_id = COALESCE(runtime_turn_id, 'runtime_' || turn_id)
           WHERE turn_id = ?`,
        )
        .run(input.turnId);
      return Effect.void;
    });
  return { calls, interruptTurn };
};

const DERIVED = [
  { commandId: "command_pause.pause.1", turnId: "turn_queued" },
  { commandId: "command_pause.pause.2", turnId: "turn_running" },
];

describe("the interrupts of a confirmed pause", () => {
  it.effect(
    "send no second interrupt to a turn whose interrupt is still in flight",
    () =>
      Effect.gen(function* () {
        const store = yield* setup;
        const interrupts = makeInterrupts(store.database, { inFlight: true });
        const services = {
          database: store.operations,
          ...interrupts,
          profile: "fixture",
        };
        const seen = yield* preview(store);
        yield* executeGoalRequest(services, confirmOf(seen));
        yield* executeGoalRequest(services, confirmOf(seen));
        expect(interrupts.calls).toEqual(DERIVED);
      }),
  );

  it.effect(
    "stop each open turn once, and a retry interrupts nothing twice",
    () =>
      Effect.gen(function* () {
        const store = yield* setup;
        const interrupts = makeInterrupts(store.database);
        const services = {
          database: store.operations,
          ...interrupts,
          profile: "fixture",
        };
        const seen = yield* preview(store);
        yield* executeGoalRequest(services, confirmOf(seen));
        expect(interrupts.calls).toEqual(DERIVED);
        const again = pausedGoal(
          yield* executeGoalRequest(services, confirmOf(seen)),
        );
        expect(again.delivery).toBe("duplicate");
        expect(interrupts.calls).toEqual(DERIVED);
      }),
  );

  it.effect(
    "keep the pause when an interrupt fails, and a retry stops the turns still open, each once",
    () =>
      Effect.gen(function* () {
        const store = yield* setup;
        const interrupts = makeInterrupts(store.database, { failFirst: true });
        const services = {
          database: store.operations,
          ...interrupts,
          profile: "fixture",
        };
        const seen = yield* preview(store);
        const failed = yield* Effect.flip(
          executeGoalRequest(services, confirmOf(seen)),
        );
        expect(failed.code).toBe("outcome_unknown");
        expect(goalRow(store.database)).toMatchObject({ state: "paused" });
        yield* executeGoalRequest(services, confirmOf(seen));
        yield* executeGoalRequest(services, confirmOf(seen));
        expect(interrupts.calls).toEqual([DERIVED[0], ...DERIVED]);
      }),
  );
});

describe("lifting a pause", () => {
  /** A person pauses the child `session_02`, the goal its parent `session_01` supervises. */
  const pauseChild = Effect.fn("pauseChild")(function* (store: Store) {
    const seen = yield* preview(store, { sessionId: "session_02" });
    yield* store.run(confirmOf(seen));
  });

  it.effect(
    "refuses the parent agent a resume, a move or a clear of a goal a person paused",
    () =>
      Effect.gen(function* () {
        const store = yield* setup;
        yield* pauseChild(store);
        const asParent = (request: GoalRequest) =>
          store.operations.executeGoalRequest(PARENT, request, "session_01");
        const errors = yield* Effect.all([
          Effect.flip(
            asParent(
              transitionGoal({
                expectedRevision: "2",
                sessionId: "session_02",
                state: "active",
              }),
            ),
          ),
          Effect.flip(
            asParent(
              transitionGoal({
                expectedRevision: "2",
                sessionId: "session_02",
                state: "cancelled",
              }),
            ),
          ),
          Effect.flip(
            asParent({
              method: "goal.clear",
              parameters: {
                commandId: "command_clear",
                expectedRevision: "2",
                sessionId: "session_02",
              },
            }),
          ),
        ]);
        errors.forEach((error) => {
          expect(error.code).toBe("session_paused");
        });
        expect(goalRow(store.database, "session_02")).toMatchObject({
          pausedBy: "command_pause",
          state: "paused",
        });
      }),
  );

  it.effect("lets a person resume it, which clears the marker", () =>
    Effect.gen(function* () {
      const store = yield* setup;
      yield* pauseChild(store);
      yield* store.run(
        transitionGoal({
          expectedRevision: "2",
          sessionId: "session_02",
          state: "active",
        }),
      );
      expect(goalRow(store.database, "session_02")).toEqual({
        pausedBy: absent,
        revision: 3,
        state: "active",
      });
      const shown = yield* store.run(showGoal("session_02"));
      expect(shown).not.toHaveProperty("goal.pausedBy");
    }),
  );

  it.effect(
    "keeps a plain goal.transition to paused as it was: no marker, and the parent resumes it",
    () =>
      Effect.gen(function* () {
        const store = yield* setup;
        const asParent = (request: GoalRequest) =>
          store.operations.executeGoalRequest(PARENT, request, "session_01");
        yield* asParent(
          transitionGoal({
            expectedRevision: "1",
            sessionId: "session_02",
            state: "paused",
          }),
        );
        expect(goalRow(store.database, "session_02")).toMatchObject({
          pausedBy: absent,
          state: "paused",
        });
        yield* asParent(
          transitionGoal({
            expectedRevision: "2",
            sessionId: "session_02",
            state: "active",
          }),
        );
        expect(goalRow(store.database, "session_02")).toMatchObject({
          state: "active",
        });
      }),
  );
});
