import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import {
  goalChangedSchema,
  sessionPauseConfirmResultSchema,
  sessionPausePreviewResultSchema,
} from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { makePreviewProofs } from "../../session/preview-proof/index.js";
import { executeGoalRequest } from "../application/index.js";
import type { GoalRequest, GoalResult } from "../records/index.js";
import { PERSON_ACTOR_ID, requirePersonWhilePaused } from "../records/index.js";
import { makeGoalDatabaseOperations } from "../store/index.js";
import {
  absent,
  insertSession,
  makeGoalTestStore,
  markGoal,
  OPERATOR,
  setGoal,
  showGoal,
  transitionGoal,
  updateGoal,
} from "../testing/store-fixture.js";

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
    "counts a running turn and both queued goal commands in one Session",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const store = yield* makeGoalTestStore;
        yield* store.run(setGoal({ text: "Keep the tree tidy" }));
        store.database
          .prepare(
            `WITH commands(name) AS (VALUES ('hold'), ('clear'), ('goal'))
             INSERT INTO command_receipts(command_id, receipt_id, method, request_digest,
               result_json, event_cursor, created_at, actor_id, target_type, target_id)
             SELECT 'command_' || name, 'receipt_' || name, 'turn.send', 'digest',
               '{}', 0, ?, 'actor_local_user', 'session', 'session_01' FROM commands`,
          )
          .run(at(0));
        store.database
          .prepare(
            `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
             revision, session_revision, created_at, updated_at, runtime_turn_id)
           VALUES ('turn_hold', 'session_01', 'command_hold', 'running', 'Hold:', 1, 1, ?, ?, 'runtime_hold'),
             ('turn_clear', 'session_01', 'command_clear', 'queued', '/goal clear', 1, 1, ?, ?, NULL),
             ('turn_goal', 'session_01', 'command_goal', 'queued', '/goal Keep the tree tidy', 1, 1, ?, ?, NULL)`,
          )
          .run(at(1), at(1), at(2), at(2), at(3), at(3));

        const seen = yield* preview(store);
        expect(seen.turns).toEqual([
          { sessionId: "session_01", turnId: "turn_hold" },
          { sessionId: "session_01", turnId: "turn_clear" },
          { sessionId: "session_01", turnId: "turn_goal" },
        ]);
      }),
  );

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
    "refuses a goal another writer moved between the confirmation's read and its write, and pauses nothing",
    () =>
      Effect.gen(function* () {
        const store = yield* setup;
        const proofs = makePreviewProofs();
        // Another writer moves the goal one revision on after the confirmation read it: the proof check runs between the read and the write.
        const operations = makeGoalDatabaseOperations({
          database: store.database,
          previewProofs: {
            matches: (binding, proof) => {
              store.database.exec(
                "UPDATE session_goals SET revision = revision + 1 WHERE session_id = 'session_01'",
              );
              return proofs.matches(binding, proof);
            },
            seal: proofs.seal,
          },
          semaphore: yield* Semaphore.make(1),
        });
        const racing = {
          ...store,
          operations,
          run: (request: GoalRequest) =>
            operations.executeGoalRequest(OPERATOR, request),
        };
        const seen = yield* preview(racing);
        const error = yield* Effect.flip(racing.run(confirmOf(seen)));
        expect(error).toMatchObject({
          code: "storage_conflict",
          retryable: true,
        });
        expect(goalRow(store.database)).toMatchObject({
          pausedBy: absent,
          state: "active",
        });
        expect(pauseReceipts(store.database)).toEqual([]);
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
    "refuses the person's own actor when it acts through a Session: that is an agent, and it neither pauses nor resumes",
    () =>
      Effect.gen(function* () {
        const store = yield* setup;
        const seen = yield* preview(store, { sessionId: "session_02" });
        // The person's actor ID with a Session behind it, as a Session credential's request carries it.
        const throughSession = (request: GoalRequest) =>
          store.operations.executeGoalRequest(OPERATOR, request, "session_01");
        const refused = yield* Effect.all([
          Effect.flip(throughSession(previewOf({ sessionId: "session_02" }))),
          Effect.flip(throughSession(confirmOf(seen))),
        ]);
        expect(refused.map(({ code }) => code)).toEqual([
          "role_denied",
          "role_denied",
        ]);
        expect(pauseReceipts(store.database)).toEqual([]);
        yield* store.run(confirmOf(seen));
        // The Node refuses the confirmed command repeated through a Session too, and hands it no receipt of the person's.
        const repeated = yield* Effect.flip(throughSession(confirmOf(seen)));
        expect(repeated.code).toBe("role_denied");
        const resume = yield* Effect.flip(
          throughSession(
            transitionGoal({
              expectedRevision: "2",
              sessionId: "session_02",
              state: "active",
            }),
          ),
        );
        expect(resume.code).toBe("session_paused");
        expect(goalRow(store.database, "session_02")).toMatchObject({
          pausedBy: "command_pause",
          state: "paused",
        });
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
          steerGoal: () => Effect.void,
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
          steerGoal: () => Effect.void,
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
          steerGoal: () => Effect.void,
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

/**
 * Two more children of `session_01`, each with one running turn and no
 * lineage row: a spawn alone links `session_04`, and a delegation alone links
 * `session_05`.
 */
const seedLinkedChildren = (database: DatabaseSync): void => {
  insertSession(database, "session_04");
  insertSession(database, "session_05");
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO session_spawns(child_session_id, parent_session_id, harness, command_id, created_at)
       VALUES ('session_04', 'session_01', 'pi', 'command_spawned', ?)`,
    )
    .run(at(0));
  database
    .prepare(
      `INSERT INTO session_delegations(child_session_id, parent_session_id,
         bound_host_authority, bound_permission_mode, created_at)
       VALUES ('session_05', 'session_01', 0, NULL, ?)`,
    )
    .run(at(0));
  const turn = database.prepare(
    `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
       revision, session_revision, created_at, updated_at, runtime_turn_id)
     VALUES (?, ?, ?, 'running', 'work', 1, 1, ?, ?, ?)`,
  );
  [
    ["turn_spawned", "session_04", at(4)],
    ["turn_delegated", "session_05", at(5)],
  ].forEach(([turnId = "", sessionId = "", created = ""]) => {
    turn.run(
      turnId,
      sessionId,
      `command_${turnId}`,
      created,
      created,
      `runtime_${turnId}`,
    );
  });
  database.exec("PRAGMA foreign_keys = ON");
};

describe("the children a pause reaches", () => {
  it.effect(
    "stops the open turn of a spawned and of a delegated child once each, and refuses an agent's work on both",
    () =>
      Effect.gen(function* () {
        const store = yield* setup;
        seedLinkedChildren(store.database);
        const interrupts = makeInterrupts(store.database);
        const services = {
          database: store.operations,
          ...interrupts,
          profile: "fixture",
          steerGoal: () => Effect.void,
        };
        const seen = yield* preview(store);
        expect(seen.turns).toEqual([
          ...OPEN_TURNS,
          { sessionId: "session_04", turnId: "turn_spawned" },
          { sessionId: "session_05", turnId: "turn_delegated" },
        ]);
        yield* executeGoalRequest(services, confirmOf(seen));
        yield* executeGoalRequest(services, confirmOf(seen));
        expect(interrupts.calls).toEqual([
          ...DERIVED,
          { commandId: "command_pause.pause.3", turnId: "turn_spawned" },
          { commandId: "command_pause.pause.4", turnId: "turn_delegated" },
        ]);
        const admits = (actorId: string, sessionId: string) =>
          Effect.try(() => {
            requirePersonWhilePaused(store.database, { actorId, sessionId });
            return "admitted";
          }).pipe(
            Effect.catch(({ cause }) =>
              Effect.succeed(
                String((cause as { readonly code?: unknown }).code),
              ),
            ),
          );
        const under = ["session_04", "session_05"];
        expect(
          yield* Effect.forEach(under, (sessionId) =>
            admits(PARENT, sessionId),
          ),
        ).toEqual(["session_paused", "session_paused"]);
        expect(
          yield* Effect.forEach(under, (sessionId) =>
            admits(PERSON_ACTOR_ID, sessionId),
          ),
        ).toEqual(["admitted", "admitted"]);
        // `session_03` stands apart: the pause does not reach it.
        expect(yield* admits(PARENT, "session_03")).toBe("admitted");
      }),
  );
});

const budgetRow = (database: DatabaseSync, sessionId: string) =>
  database
    .prepare(
      `SELECT state, budget_used AS used, paused_by AS pausedBy
       FROM session_goals WHERE session_id = ?`,
    )
    .get(sessionId);

/** The tree of `setup`, where the child `session_02` holds a goal with a budget of 2 turns. */
const budgetedSetup = Effect.gen(function* () {
  yield* TestClock.setTime(START);
  const store = yield* makeGoalTestStore;
  seedTree(store.database);
  yield* store.run(setGoal({}));
  yield* store.run({
    method: "goal.set",
    parameters: {
      budget: { limit: 2, unit: "turns" },
      commandId: "command_set_2",
      sessionId: "session_02",
      text: "Ship the slice.",
    },
  });
  return store;
});

/** What the budget step answers for `count` new turns on `session_02`, one after another. */
const spend = (store: Store, count: number) =>
  Effect.forEach(Array.from({ length: count }), () =>
    store.operations.spendGoalBudget("session_02"),
  );

describe("a goal's budget under a pause", () => {
  it.effect(
    "counts no turn while a person's pause holds the goal, never moves it to budget and counts again after the person resumes",
    () =>
      Effect.gen(function* () {
        const store = yield* budgetedSetup;
        const seen = yield* preview(store, { sessionId: "session_02" });
        yield* store.run(confirmOf(seen));
        // Each refused turn of an agent reaches the budget step first.
        expect(yield* spend(store, 4)).toEqual([
          "none",
          "none",
          "none",
          "none",
        ]);
        expect(budgetRow(store.database, "session_02")).toEqual({
          pausedBy: "command_pause",
          state: "paused",
          used: 0,
        });
        expect(goalRow(store.database, "session_02")).toMatchObject({
          revision: 2,
        });
        yield* store.run(
          transitionGoal({
            expectedRevision: "2",
            sessionId: "session_02",
            state: "active",
          }),
        );
        expect(yield* spend(store, 3)).toEqual(["spent", "spent", "exhausted"]);
        expect(budgetRow(store.database, "session_02")).toEqual({
          pausedBy: absent,
          state: "budget",
          used: 2,
        });
      }),
  );

  it.effect(
    "counts no turn on a child while a person's pause holds the goal above it",
    () =>
      Effect.gen(function* () {
        const store = yield* budgetedSetup;
        const seen = yield* preview(store);
        yield* store.run(confirmOf(seen));
        expect(yield* spend(store, 4)).toEqual([
          "none",
          "none",
          "none",
          "none",
        ]);
        expect(budgetRow(store.database, "session_02")).toEqual({
          pausedBy: absent,
          state: "active",
          used: 0,
        });
      }),
  );

  it.effect(
    "counts turns as before under a plain goal.transition to paused, which refuses no turn",
    () =>
      Effect.gen(function* () {
        const store = yield* budgetedSetup;
        yield* store.operations.executeGoalRequest(
          PARENT,
          transitionGoal({
            expectedRevision: "1",
            sessionId: "session_02",
            state: "paused",
          }),
          "session_01",
        );
        expect(yield* spend(store, 3)).toEqual(["spent", "spent", "exhausted"]);
        expect(budgetRow(store.database, "session_02")).toEqual({
          pausedBy: absent,
          state: "budget",
          used: 2,
        });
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
    "refuses the parent agent an update or a mark of a goal a person paused, and the person still changes it",
    () =>
      Effect.gen(function* () {
        const store = yield* setup;
        yield* pauseChild(store);
        const asParent = (request: GoalRequest) =>
          store.operations.executeGoalRequest(PARENT, request, "session_01");
        const errors = yield* Effect.all([
          Effect.flip(
            asParent(
              updateGoal({ expectedRevision: "2", sessionId: "session_02" }),
            ),
          ),
          Effect.flip(
            asParent(
              markGoal({
                expectedRevision: "2",
                line: 1,
                sessionId: "session_02",
              }),
            ),
          ),
        ]);
        expect(errors.map(({ code }) => code)).toEqual([
          "session_paused",
          "session_paused",
        ]);
        expect(goalRow(store.database, "session_02")).toEqual({
          pausedBy: "command_pause",
          revision: 2,
          state: "paused",
        });
        // The person's own update goes through, and the pause still holds after it.
        yield* store.run(
          updateGoal({ expectedRevision: "2", sessionId: "session_02" }),
        );
        expect(goalRow(store.database, "session_02")).toEqual({
          pausedBy: "command_pause",
          revision: 3,
          state: "paused",
        });
      }),
  );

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
