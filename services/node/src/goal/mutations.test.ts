import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import {
  goalChangedSchema,
  goalClearResultSchema,
  goalListResultSchema,
  goalMarkResultSchema,
  goalSetResultSchema,
  goalShowResultSchema,
  goalTransitionResultSchema,
  goalUpdateResultSchema,
  MAX_GOAL_TEXT_BYTES,
  sessionPauseConfirmResultSchema,
  sessionPausePreviewResultSchema,
} from "@maiaos/protocol";
import { Effect, Result } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { GoalResult } from "./contract.js";
import {
  absent,
  clearGoal,
  insertSession,
  insertTurnHistory,
  makeGoalTestStore,
  setGoal,
  showGoal,
  updateGoal,
} from "./testing/store-fixture.js";

const START = Date.parse("2026-11-22T10:00:00.000Z");
const FIRST = "Ship the slice.";
const SECOND = "Ship the slice and its docs.";

const digestOf = (text: string): string =>
  `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;

const goalOf = (result: GoalResult) => {
  if (!("goal" in result) || result.goal === null)
    throw new Error("The result carries no goal.");
  return result.goal;
};

/** The protocol schema of the result's method decodes it; a result off the contract throws. */
const decodeResult = (result: GoalResult): unknown => {
  switch (result.method) {
    case "goal.clear":
      return goalClearResultSchema.parse(result);
    case "goal.list":
      return goalListResultSchema.parse(result);
    case "goal.set":
      return goalSetResultSchema.parse(result);
    case "goal.mark":
      return goalMarkResultSchema.parse(result);
    case "goal.show":
      return goalShowResultSchema.parse(result);
    case "goal.transition":
      return goalTransitionResultSchema.parse(result);
    case "goal.update":
      return goalUpdateResultSchema.parse(result);
    case "session.pause.confirm":
      return sessionPauseConfirmResultSchema.parse(result);
    case "session.pause.preview":
      return sessionPausePreviewResultSchema.parse(result);
  }
};

const count = (database: DatabaseSync, table: string): number =>
  Number(database.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);

const goalEvents = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT aggregate_type AS aggregateType, aggregate_id AS aggregateId,
         aggregate_sequence AS sequence, command_id AS commandId,
         source, payload_json AS payload
       FROM domain_events WHERE event_type = 'goal.changed' ORDER BY event_id`,
    )
    .all()
    .map((row) => ({
      aggregateId: row.aggregateId,
      aggregateType: row.aggregateType,
      commandId: row.commandId,
      payload: JSON.parse(String(row.payload)) as unknown,
      sequence: row.sequence,
      source: row.source,
    }));

/** Every row a goal change must leave alone: the Session, its turns and its history. */
const sessionState = (database: DatabaseSync): string =>
  ["sessions", "session_turns", "session_stream_records"]
    .flatMap((table) => database.prepare(`SELECT * FROM ${table}`).all())
    .map((row) => JSON.stringify(row))
    .join("\n");

describe("goal.set and goal.show", () => {
  it.effect("sets a goal with a receipt and shows it", () =>
    Effect.gen(function* () {
      const { run } = yield* makeGoalTestStore;
      yield* TestClock.setTime(START);
      const set = yield* run(setGoal({}));
      expect(set).toMatchObject({
        commandId: "command_set",
        delivery: "new",
        goal: {
          digest: digestOf(FIRST),
          revision: "1",
          sessionId: "session_01",
          setAt: "2026-11-22T10:00:00.000Z",
          text: FIRST,
        },
        method: "goal.set",
        receipt: {
          aggregateRevision: "1",
          method: "goal.set",
          target: { id: "session_01", type: "session-goal" },
        },
      });
      expect(yield* run(showGoal())).toEqual({
        goal: goalOf(set),
        method: "goal.show",
        revision: "1",
        sessionId: "session_01",
      });
    }),
  );

  it.effect("shows no goal and no revision before one was ever set", () =>
    Effect.gen(function* () {
      const { run } = yield* makeGoalTestStore;
      expect(yield* run(showGoal())).toEqual({
        goal: absent,
        method: "goal.show",
        revision: absent,
        sessionId: "session_01",
      });
    }),
  );

  it.effect("refuses a Session that does not exist, for every operation", () =>
    Effect.gen(function* () {
      const { database, run } = yield* makeGoalTestStore;
      const requests = [
        showGoal("session_absent"),
        setGoal({ sessionId: "session_absent" }),
        updateGoal({ sessionId: "session_absent" }),
        clearGoal({ sessionId: "session_absent" }),
      ];
      const errors = yield* Effect.forEach(requests, (request) =>
        Effect.flip(run(request)),
      );
      expect(errors.map(({ code }) => code)).toEqual([
        "resource_not_found",
        "resource_not_found",
        "resource_not_found",
        "resource_not_found",
      ]);
      expect(count(database, "session_goals")).toBe(0);
    }),
  );

  it.effect("refuses a set while a goal is active and changes nothing", () =>
    Effect.gen(function* () {
      const { database, run } = yield* makeGoalTestStore;
      yield* run(setGoal({}));
      const refused = yield* Effect.flip(
        run(setGoal({ commandId: "command_again", text: SECOND })),
      );
      expect(refused).toMatchObject({
        code: "storage_conflict",
        message: "The Session already has a goal; use goal update.",
      });
      expect(goalOf(yield* run(showGoal()))).toMatchObject({
        revision: "1",
        text: FIRST,
      });
      expect(goalEvents(database)).toHaveLength(1);
      expect(count(database, "command_receipts")).toBe(1);
    }),
  );

  it.effect(
    "refuses text that is empty, only whitespace or over the byte cap",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeGoalTestStore;
        const refused = yield* Effect.forEach(
          [
            "",
            " \n\t ",
            "x".repeat(MAX_GOAL_TEXT_BYTES + 1),
            "é".repeat(MAX_GOAL_TEXT_BYTES / 2 + 1),
          ],
          (text) => Effect.flip(run(setGoal({ text }))),
        );
        expect(refused.map(({ code }) => code)).toEqual([
          "frame_invalid",
          "frame_invalid",
          "frame_invalid",
          "frame_invalid",
        ]);
        expect(count(database, "session_goals")).toBe(0);
      }),
  );

  it.effect("refuses an expected revision the protocol schema refuses", () =>
    Effect.gen(function* () {
      const { database, run } = yield* makeGoalTestStore;
      yield* run(setGoal({}));
      const refused = yield* Effect.forEach(["0", "01", "one"], (revision) =>
        Effect.flip(run(updateGoal({ expectedRevision: revision }))),
      );
      expect(refused.map(({ code }) => code)).toEqual([
        "frame_invalid",
        "frame_invalid",
        "frame_invalid",
      ]);
      expect(goalEvents(database)).toHaveLength(1);
    }),
  );

  it.effect(
    "keeps a goal at the byte cap, which the journal's own cap would refuse",
    () =>
      Effect.gen(function* () {
        const { run } = yield* makeGoalTestStore;
        const text = "é".repeat(MAX_GOAL_TEXT_BYTES / 2);
        const set = yield* run(setGoal({ text }));
        expect(goalOf(set).text).toBe(text);
        const replayed = yield* run(setGoal({ text }));
        expect(replayed).toMatchObject({ delivery: "duplicate" });
        expect(goalOf(replayed).text).toBe(text);
      }),
  );
});

describe("goal.update and goal.clear", () => {
  it.effect(
    "replaces the text at the expected revision and advances it by one",
    () =>
      Effect.gen(function* () {
        const { run } = yield* makeGoalTestStore;
        yield* TestClock.setTime(START);
        yield* run(setGoal({}));
        yield* TestClock.adjust("1 hour");
        const updated = yield* run(updateGoal({}));
        expect(updated).toMatchObject({
          delivery: "new",
          expectedRevision: "1",
          goal: {
            digest: digestOf(SECOND),
            revision: "2",
            setAt: "2026-11-22T11:00:00.000Z",
            text: SECOND,
          },
          method: "goal.update",
          receipt: { aggregateRevision: "2", method: "goal.update" },
        });
        expect(yield* run(showGoal())).toMatchObject({
          goal: goalOf(updated),
          revision: "2",
        });
      }),
  );

  it.effect(
    "clears the goal, keeps counting the revision and sets again after it",
    () =>
      Effect.gen(function* () {
        const { run } = yield* makeGoalTestStore;
        yield* run(setGoal({}));
        const cleared = yield* run(clearGoal({}));
        expect(cleared).toMatchObject({
          delivery: "new",
          expectedRevision: "1",
          method: "goal.clear",
          receipt: { aggregateRevision: "2", method: "goal.clear" },
          revision: "2",
          sessionId: "session_01",
        });
        expect(yield* run(showGoal())).toEqual({
          goal: absent,
          method: "goal.show",
          revision: "2",
          sessionId: "session_01",
        });
        const again = yield* run(setGoal({ commandId: "command_set_again" }));
        expect(goalOf(again)).toMatchObject({ revision: "3", text: FIRST });
      }),
  );

  it.effect("refuses an update or a clear when there is no active goal", () =>
    Effect.gen(function* () {
      const { run } = yield* makeGoalTestStore;
      const never = yield* Effect.all([
        Effect.flip(run(updateGoal({}))),
        Effect.flip(run(clearGoal({}))),
      ]);
      yield* run(setGoal({}));
      yield* run(clearGoal({ commandId: "command_clear_real" }));
      const cleared = yield* Effect.all([
        Effect.flip(
          run(updateGoal({ commandId: "command_u2", expectedRevision: "2" })),
        ),
        Effect.flip(
          run(clearGoal({ commandId: "command_c2", expectedRevision: "2" })),
        ),
      ]);
      [...never, ...cleared].forEach((error) => {
        expect(error).toMatchObject({
          code: "resource_not_found",
          message: "The Session has no goal.",
        });
      });
    }),
  );

  it.effect("refuses a stale expected revision and changes nothing", () =>
    Effect.gen(function* () {
      const { database, run } = yield* makeGoalTestStore;
      yield* run(setGoal({}));
      yield* run(updateGoal({}));
      const stale = yield* Effect.all([
        Effect.flip(
          run(updateGoal({ commandId: "command_stale_u", text: "late" })),
        ),
        Effect.flip(run(clearGoal({ commandId: "command_stale_c" }))),
        Effect.flip(
          run(
            updateGoal({ commandId: "command_ahead", expectedRevision: "3" }),
          ),
        ),
      ]);
      stale.forEach((error) => {
        expect(error).toMatchObject({
          code: "storage_conflict",
          retryable: true,
        });
      });
      expect(goalOf(yield* run(showGoal()))).toMatchObject({
        revision: "2",
        text: SECOND,
      });
      expect(goalEvents(database)).toHaveLength(2);
      expect(count(database, "command_receipts")).toBe(2);
    }),
  );

  it.effect("lets exactly one of two updates at the same revision win", () =>
    Effect.gen(function* () {
      const { database, run } = yield* makeGoalTestStore;
      yield* run(setGoal({}));
      const [left, right] = yield* Effect.all(
        [
          Effect.result(
            run(updateGoal({ commandId: "command_left", text: "left" })),
          ),
          Effect.result(
            run(updateGoal({ commandId: "command_right", text: "right" })),
          ),
        ],
        { concurrency: 2 },
      );
      const results = [left, right];
      expect(results.filter(Result.isSuccess)).toHaveLength(1);
      const failed = results.filter(Result.isFailure);
      expect(failed).toHaveLength(1);
      expect(failed[0]?.failure).toMatchObject({ code: "storage_conflict" });
      const winner = results.find(Result.isSuccess);
      expect(goalOf(yield* run(showGoal()))).toMatchObject({
        revision: "2",
        text: winner === undefined ? "" : goalOf(winner.success).text,
      });
      expect(goalEvents(database)).toHaveLength(2);
    }),
  );

  it.effect(
    "rolls the whole change back when it fails inside the transaction",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeGoalTestStore;
        yield* run(setGoal({}));
        const before = {
          events: goalEvents(database),
          receipts: count(database, "command_receipts"),
          revisions: database
            .prepare("SELECT * FROM aggregate_revisions")
            .all(),
        };
        database.exec(
          `CREATE TRIGGER goal_injected_failure BEFORE UPDATE ON aggregate_revisions
         BEGIN SELECT RAISE(ABORT, 'injected failure'); END`,
        );
        const failed = yield* Effect.flip(run(updateGoal({})));
        expect(failed).toMatchObject({ code: "storage_failed" });
        database.exec("DROP TRIGGER goal_injected_failure");
        expect(goalOf(yield* run(showGoal()))).toMatchObject({
          digest: digestOf(FIRST),
          revision: "1",
          text: FIRST,
        });
        expect({
          events: goalEvents(database),
          receipts: count(database, "command_receipts"),
          revisions: database
            .prepare("SELECT * FROM aggregate_revisions")
            .all(),
        }).toEqual(before);
        const retried = yield* run(updateGoal({}));
        expect(retried).toMatchObject({ delivery: "new" });
        expect(goalOf(retried).revision).toBe("2");
      }),
  );

  it.effect("never touches the Session row, its turns or its history", () =>
    Effect.gen(function* () {
      const { database, run } = yield* makeGoalTestStore;
      insertTurnHistory(database, "session_01");
      const before = sessionState(database);
      expect(before).toContain("review the diff");
      yield* run(setGoal({}));
      yield* run(updateGoal({}));
      yield* run(clearGoal({ expectedRevision: "2" }));
      yield* run(setGoal({ commandId: "command_set_again" }));
      expect(sessionState(database)).toBe(before);
      expect(count(database, "sessions")).toBe(1);
      expect(count(database, "session_turns")).toBe(1);
      expect(count(database, "session_stream_records")).toBe(1);
    }),
  );

  it.effect("keeps each Session's goal apart", () =>
    Effect.gen(function* () {
      const { database, run } = yield* makeGoalTestStore;
      insertSession(database, "session_02");
      yield* run(setGoal({}));
      yield* run(
        setGoal({
          commandId: "command_other",
          sessionId: "session_02",
          text: "Other.",
        }),
      );
      yield* run(updateGoal({}));
      expect(goalOf(yield* run(showGoal("session_02")))).toMatchObject({
        revision: "1",
        text: "Other.",
      });
    }),
  );
});

describe("the Sessions a goal reaches", () => {
  const refusal = {
    code: "command_not_implemented",
    message: "Goals reach Claude Code and Codex Sessions only.",
  };

  it.effect(
    "refuses to set or update the goal of a Pi Session and writes nothing",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeGoalTestStore;
        insertSession(database, "session_pi", "pi");
        const refused = yield* Effect.all([
          Effect.flip(run(setGoal({ sessionId: "session_pi" }))),
          Effect.flip(run(updateGoal({ sessionId: "session_pi" }))),
        ]);
        refused.forEach((error) => {
          expect(error).toMatchObject(refusal);
        });
        expect(count(database, "session_goals")).toBe(0);
        expect(count(database, "command_receipts")).toBe(0);
        expect(goalEvents(database)).toHaveLength(0);
      }),
  );

  it.effect(
    "refuses an update to a goal row a Pi Session holds, and still shows and clears it",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeGoalTestStore;
        insertSession(database, "session_pi", "pi");
        database
          .prepare(
            `INSERT INTO session_goals(session_id, revision, text, digest, set_at, updated_at)
             VALUES ('session_pi', 1, ?, ?, ?, ?)`,
          )
          .run(
            FIRST,
            digestOf(FIRST),
            "2026-11-22T10:00:00.000Z",
            "2026-11-22T10:00:00.000Z",
          );
        database.exec(
          `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
           VALUES ('session-goal', 'session_pi', 1)`,
        );
        expect(
          yield* Effect.flip(run(updateGoal({ sessionId: "session_pi" }))),
        ).toMatchObject(refusal);
        expect(goalOf(yield* run(showGoal("session_pi"))).text).toBe(FIRST);
        const cleared = yield* run(clearGoal({ sessionId: "session_pi" }));
        expect(cleared).toMatchObject({ method: "goal.clear", revision: "2" });
      }),
  );

  it.effect("sets a goal on a Claude Code and on a Codex Session", () =>
    Effect.gen(function* () {
      const { database, run } = yield* makeGoalTestStore;
      insertSession(database, "session_codex", "codex-cli");
      const claude = yield* run(setGoal({}));
      const codex = yield* run(
        setGoal({ commandId: "command_codex", sessionId: "session_codex" }),
      );
      expect(goalOf(claude).sessionId).toBe("session_01");
      expect(goalOf(codex).sessionId).toBe("session_codex");
      expect(
        database
          .prepare("SELECT executor FROM session_executor_bindings ORDER BY 1")
          .all()
          .map((row) => row.executor),
      ).toEqual(["claude-code", "codex-cli"]);
    }),
  );
});

describe("the goal.changed event", () => {
  it.effect(
    "appends one event per change, with the digest and revisions and never the text",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeGoalTestStore;
        yield* TestClock.setTime(START);
        yield* run(setGoal({}));
        yield* run(updateGoal({}));
        yield* run(clearGoal({ expectedRevision: "2" }));
        yield* run(setGoal({ commandId: "command_set_again" }));
        yield* Effect.flip(run(setGoal({ commandId: "command_refused" })));
        const events = goalEvents(database);
        expect(events.map(({ payload }) => payload)).toEqual([
          {
            change: "set",
            digest: digestOf(FIRST),
            previousRevision: absent,
            revision: "1",
            sessionId: "session_01",
          },
          {
            change: "updated",
            digest: digestOf(SECOND),
            previousRevision: "1",
            revision: "2",
            sessionId: "session_01",
          },
          {
            change: "cleared",
            digest: absent,
            previousRevision: "2",
            revision: "3",
            sessionId: "session_01",
          },
          {
            change: "set",
            digest: digestOf(FIRST),
            previousRevision: "3",
            revision: "4",
            sessionId: "session_01",
          },
        ]);
        expect(
          events.map(
            ({ aggregateId, aggregateType, commandId, sequence, source }) => ({
              aggregateId,
              aggregateType,
              commandId,
              sequence,
              source,
            }),
          ),
        ).toEqual(
          [
            "command_set",
            "command_update",
            "command_clear",
            "command_set_again",
          ].map((commandId, index) => ({
            aggregateId: "session_01",
            aggregateType: "session-goal",
            commandId,
            sequence: index + 1,
            source: "goal",
          })),
        );
        expect(JSON.stringify(events)).not.toContain(FIRST);
        expect(JSON.stringify(events)).not.toContain(SECOND);
      }),
  );
});

describe("a command id used again", () => {
  it.effect(
    "replays the first receipt for the same input and appends nothing",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeGoalTestStore;
        const first = yield* run(setGoal({}));
        const again = yield* run(setGoal({}));
        expect(again).toMatchObject({ delivery: "duplicate" });
        expect(again).toEqual({ ...first, delivery: "duplicate" });
        expect(goalEvents(database)).toHaveLength(1);
        expect(count(database, "command_receipts")).toBe(1);
      }),
  );

  it.effect(
    "replays an update and a clear, and refuses other input under the same id",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeGoalTestStore;
        yield* run(setGoal({}));
        const updated = yield* run(updateGoal({}));
        expect(yield* run(updateGoal({}))).toEqual({
          ...updated,
          delivery: "duplicate",
        });
        const different = yield* Effect.all([
          Effect.flip(run(updateGoal({ text: "Another goal." }))),
          Effect.flip(run(updateGoal({ expectedRevision: "2" }))),
          Effect.flip(
            run(
              clearGoal({ commandId: "command_update", expectedRevision: "2" }),
            ),
          ),
        ]);
        different.forEach((error) => {
          expect(error).toMatchObject({
            code: "storage_conflict",
            message:
              "The command identifier was already used for different input.",
          });
        });
        const cleared = yield* run(clearGoal({ expectedRevision: "2" }));
        expect(yield* run(clearGoal({ expectedRevision: "2" }))).toEqual({
          ...cleared,
          delivery: "duplicate",
        });
        expect(goalEvents(database)).toHaveLength(3);
      }),
  );

  it.effect(
    "keeps the first receipt, and says so, when the goal moved on before the replay",
    () =>
      Effect.gen(function* () {
        const { run } = yield* makeGoalTestStore;
        yield* run(setGoal({}));
        yield* run(updateGoal({}));
        const replayed = yield* Effect.flip(run(setGoal({})));
        expect(replayed).toMatchObject({
          code: "storage_conflict",
          message:
            "The Session goal changed after this command; read it with goal show.",
        });
        expect(goalOf(yield* run(showGoal()))).toMatchObject({
          revision: "2",
          text: SECOND,
        });
      }),
  );
});

describe("the protocol contract", () => {
  it.effect(
    "returns results the protocol result schemas decode unchanged, replays and shows included",
    () =>
      Effect.gen(function* () {
        const { run } = yield* makeGoalTestStore;
        const results = [
          yield* run(showGoal()),
          yield* run(setGoal({})),
          yield* run(setGoal({})),
          yield* run(showGoal()),
          yield* run(updateGoal({})),
          yield* run(updateGoal({})),
          yield* run(clearGoal({ expectedRevision: "2" })),
          yield* run(clearGoal({ expectedRevision: "2" })),
          yield* run(showGoal()),
          yield* run(setGoal({ commandId: "command_set_again" })),
        ];
        results.forEach((result) => {
          expect(decodeResult(result)).toEqual(result);
        });
        expect(results.map(({ method }) => method)).toEqual([
          "goal.show",
          "goal.set",
          "goal.set",
          "goal.show",
          "goal.update",
          "goal.update",
          "goal.clear",
          "goal.clear",
          "goal.show",
          "goal.set",
        ]);
        expect(results[8]).toMatchObject({ goal: absent, revision: "3" });
      }),
  );

  it.effect(
    "appends only payloads the protocol schema decodes: a digest unless cleared, no previous revision on the first set alone",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeGoalTestStore;
        yield* run(setGoal({}));
        yield* run(updateGoal({}));
        yield* run(clearGoal({ expectedRevision: "2" }));
        yield* run(setGoal({ commandId: "command_set_again" }));
        const decoded = goalEvents(database).map(({ payload }) =>
          goalChangedSchema.parse(payload),
        );
        expect(decoded.map(({ change }) => change)).toEqual([
          "set",
          "updated",
          "cleared",
          "set",
        ]);
        expect(decoded.map(({ digest }) => digest === absent)).toEqual([
          false,
          false,
          true,
          false,
        ]);
        expect(
          decoded.map(({ previousRevision }) => previousRevision === absent),
        ).toEqual([true, false, false, false]);
      }),
  );
});
