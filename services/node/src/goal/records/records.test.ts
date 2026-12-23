import { it } from "@effect/vitest";
import {
  goalShowResultSchema,
  goalUpdateResultSchema,
  MAX_GOAL_HISTORY,
  SESSION_LIST_GOAL_PREVIEW_LENGTH,
} from "@maiaos/protocol";
import { Effect, Result } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  absent,
  clearGoal,
  insertSession,
  makeGoalTestStore,
  markGoal,
  OPERATOR,
  setGoal,
  transitionGoal,
  updateGoal,
} from "../testing/store-fixture.js";

import { goalPreviewOf, requireGoalSession } from "./records.js";

const START = Date.parse("2026-12-05T10:00:00.000Z");
const PARENT = "actor_session_parent";
const TESTS = { run: "pnpm test", text: "Tests pass." } as const;
const DOCS = { text: "Docs updated." } as const;

const stored = Effect.gen(function* () {
  yield* TestClock.setTime(START);
  return yield* makeGoalTestStore;
});

const withDod = (
  dod: readonly { readonly run?: string; readonly text: string }[],
) => {
  const request = setGoal({});
  return { ...request, parameters: { ...request.parameters, dod } } as const;
};

const updateWith = (input: {
  readonly commandId: string;
  readonly dod?: readonly { readonly run?: string; readonly text: string }[];
  readonly expectedRevision: string;
  readonly text?: string;
}) => {
  const { parameters } = updateGoal(input);
  const { text: _text, ...rest } = parameters;
  return {
    method: "goal.update",
    parameters: {
      ...rest,
      ...(input.text === undefined ? {} : { text: input.text }),
      ...(input.dod === undefined ? {} : { dod: input.dod }),
    },
  } as const;
};

const historyOf = (sessionId = "session_01", history = MAX_GOAL_HISTORY) =>
  ({ method: "goal.show", parameters: { history, sessionId } }) as const;

describe("a goal's versions", () => {
  it.effect(
    "numbers each set and update, keeps every version and lists the newest first",
    () =>
      Effect.gen(function* () {
        const { operations, run } = yield* stored;
        yield* run(withDod([TESTS]));
        yield* TestClock.adjust("1 hour");
        yield* operations.executeGoalRequest(
          PARENT,
          updateWith({
            commandId: "command_text",
            expectedRevision: "1",
            text: "Ship the slice and its docs.",
          }),
        );
        const shown = goalShowResultSchema.parse(yield* run(historyOf()));
        expect(shown.goal).toMatchObject({
          dod: [{ done: absent, line: 1, ...TESTS }],
          revision: "2",
          text: "Ship the slice and its docs.",
          version: 2,
        });
        expect(shown.history).toEqual([
          {
            digest: shown.goal?.digest,
            dod: [TESTS],
            setAt: "2026-12-05T11:00:00.000Z",
            setBy: PARENT,
            text: "Ship the slice and its docs.",
            version: 2,
          },
          {
            digest: expect.stringMatching(/^sha256:/u) as unknown,
            dod: [TESTS],
            setAt: "2026-12-05T10:00:00.000Z",
            setBy: OPERATOR,
            text: "Ship the slice.",
            version: 1,
          },
        ]);
        const newest = goalShowResultSchema.parse(
          yield* run(historyOf("session_01", 1)),
        );
        expect(newest.history?.map(({ version }) => version)).toEqual([2]);
        const plain = yield* run({
          method: "goal.show",
          parameters: { sessionId: "session_01" },
        });
        expect(plain).not.toHaveProperty("history");
      }),
  );

  it.effect(
    "replaces the definition of done alone, keeping the text and the mark of each line whose text and check stay",
    () =>
      Effect.gen(function* () {
        const { run } = yield* stored;
        yield* run(withDod([TESTS, DOCS]));
        yield* run(markGoal({ expectedRevision: "1", line: 1 }));
        yield* run(markGoal({ expectedRevision: "2", line: 2 }));
        const updated = goalUpdateResultSchema.parse(
          yield* run(
            updateWith({
              commandId: "command_dod",
              dod: [
                { text: "Changelog written." },
                TESTS,
                { run: "pnpm docs:check", text: "Docs updated." },
              ],
              expectedRevision: "3",
            }),
          ),
        );
        expect(updated.goal).toMatchObject({
          revision: "4",
          state: "active",
          text: "Ship the slice.",
          version: 2,
        });
        expect(
          updated.goal.dod.map(({ done, line, run: check, text }) => ({
            check,
            done: done === null ? "open" : "done",
            line,
            text,
          })),
        ).toEqual([
          {
            check: undefined,
            done: "open",
            line: 1,
            text: "Changelog written.",
          },
          { check: "pnpm test", done: "done", line: 2, text: "Tests pass." },
          {
            check: "pnpm docs:check",
            done: "open",
            line: 3,
            text: "Docs updated.",
          },
        ]);
      }),
  );

  it.effect(
    "keeps counting versions across a clear, and a clear keeps the history",
    () =>
      Effect.gen(function* () {
        const { run } = yield* stored;
        yield* run(setGoal({}));
        yield* run(clearGoal({}));
        const cleared = goalShowResultSchema.parse(yield* run(historyOf()));
        expect(cleared.goal).toBeNull();
        expect(cleared.history?.map(({ version }) => version)).toEqual([1]);
        yield* run(
          setGoal({ commandId: "command_again", text: "Start again." }),
        );
        const again = goalShowResultSchema.parse(yield* run(historyOf()));
        expect(again.goal).toMatchObject({ text: "Start again.", version: 2 });
        expect(again.history?.map(({ text }) => text)).toEqual([
          "Start again.",
          "Ship the slice.",
        ]);
      }),
  );

  it.effect(
    "answers a retried update with its first receipt and refuses the command id with another definition of done",
    () =>
      Effect.gen(function* () {
        const { run } = yield* stored;
        yield* run(withDod([TESTS]));
        const update = updateWith({
          commandId: "command_dod",
          dod: [DOCS],
          expectedRevision: "1",
        });
        yield* run(update);
        expect(yield* run(update)).toMatchObject({ delivery: "duplicate" });
        const other = yield* Effect.result(
          run(
            updateWith({
              commandId: "command_dod",
              dod: [TESTS],
              expectedRevision: "1",
            }),
          ),
        );
        expect(Result.isFailure(other)).toBe(true);
        const shown = goalShowResultSchema.parse(yield* run(historyOf()));
        expect(shown.history?.map(({ version }) => version)).toEqual([2, 1]);
      }),
  );
});

describe("the open goals a Session list carries", () => {
  it.effect(
    "lists each open goal in the asked order, with its state and the start of its text",
    () =>
      Effect.gen(function* () {
        const { database, operations, run } = yield* stored;
        ["session_02", "session_03", "session_04", "session_05"].forEach(
          (sessionId) => {
            insertSession(database, sessionId);
          },
        );
        yield* run(setGoal({ text: "Ship\n  the   slice." }));
        yield* run(
          setGoal({ commandId: "command_set_2", sessionId: "session_02" }),
        );
        yield* run(
          transitionGoal({
            expectedRevision: "1",
            sessionId: "session_02",
            state: "paused",
          }),
        );
        yield* run(
          setGoal({ commandId: "command_set_3", sessionId: "session_03" }),
        );
        yield* run(
          transitionGoal({
            expectedRevision: "1",
            sessionId: "session_03",
            state: "done",
          }),
        );
        yield* run(
          setGoal({ commandId: "command_set_5", sessionId: "session_05" }),
        );
        yield* run(clearGoal({ sessionId: "session_05" }));

        expect(
          yield* operations.readOpenGoals([
            "session_05",
            "session_04",
            "session_03",
            "session_02",
            "session_01",
          ]),
        ).toEqual([
          { sessionId: "session_02", state: "paused", text: "Ship the slice." },
          { sessionId: "session_01", state: "active", text: "Ship the slice." },
        ]);
        expect(yield* operations.readOpenGoals([])).toEqual([]);
      }),
  );

  it("cuts a long text at the preview length, ending in an ellipsis", () => {
    const long = goalPreviewOf("word ".repeat(100));
    expect(long.length).toBeLessThanOrEqual(SESSION_LIST_GOAL_PREVIEW_LENGTH);
    expect(long.length).toBeGreaterThan(SESSION_LIST_GOAL_PREVIEW_LENGTH - 6);
    expect(long.endsWith("…")).toBe(true);
    expect(goalPreviewOf("  Ship it.  ")).toBe("Ship it.");
    const emoji = goalPreviewOf("🚀".repeat(150));
    expect(emoji.length).toBeLessThanOrEqual(SESSION_LIST_GOAL_PREVIEW_LENGTH);
    expect(emoji).toBe(`${"🚀".repeat(99)}…`);
  });

  it.effect(
    "admits bound vendor Sessions and managed Pi Sessions after a switch",
    () =>
      Effect.gen(function* () {
        const { database } = yield* stored;
        expect(() => {
          requireGoalSession(database, "session_01");
        }).not.toThrow();
        database.exec(
          "UPDATE sessions SET runtime = 'pi', profile = 'pi-rpc' WHERE session_id = 'session_01'",
        );
        expect(() => {
          requireGoalSession(database, "session_01");
        }).not.toThrow();
        insertSession(database, "session_pi", "pi");
        expect(() => {
          requireGoalSession(database, "session_pi");
        }).not.toThrow();
        expect(() => {
          requireGoalSession(database, "session_missing");
        }).toThrow(/not found/u);
      }),
  );
});
