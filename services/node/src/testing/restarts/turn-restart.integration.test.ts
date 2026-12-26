import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { describe, expect } from "vitest";

import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../settings/index.js";

import {
  killAgentWhileStreaming,
  RESTART_TIMEOUT_MILLISECONDS,
  type RestartResult,
  restartWhileStreaming,
  runRestart,
} from "./turn-restart.js";

const decodeCall = Schema.decodeUnknownSync(
  Schema.Struct({
    method: Schema.optional(Schema.String),
    params: Schema.optional(Schema.Unknown),
  }),
);

/** One turn, queued again as itself after the stop, then completed once. */
const expectOneTurn = ({ events, turns }: RestartResult): string => {
  expect(turns.map(({ state }) => state)).toEqual(["completed"]);
  expect(events.map(({ eventType }) => eventType)).toEqual([
    "turn.queued",
    "turn.dispatching",
    "turn.started",
    "turn.queued",
    "turn.dispatching",
    "turn.started",
    "turn.completed",
  ]);
  expect(events[3]?.resumed).toBe("node_restart");
  return turns[0]?.turnId ?? "";
};

/** The journal keeps the cut output, marks the resume and completes the turn once. */
const expectJournal = ({ stream }: RestartResult, turnId: string): void => {
  const ofTurn = stream.filter((record) => record.turnId === turnId);
  const ofType = (type: string) =>
    ofTurn.filter((record) => record.type === type);
  expect(ofType("turn.started").map(({ resumed }) => resumed)).toEqual([
    undefined,
    "node_restart",
  ]);
  expect(ofType("turn.completed").map(({ status }) => status)).toEqual([
    "completed",
  ]);
  const items = ofType("item.completed");
  expect(items.map(({ status }) => status)).toEqual([
    "interrupted",
    "completed",
  ]);
  expect(items[0]?.item?.text).toContain("chunk 10;");
  expect(items[1]?.item?.text).toBe("streamed 80 chunks");
};

/** The harness reopens its thread by ID and gets the resume marker first. */
const expectHarnessResumed = ({ requests }: RestartResult): void => {
  const calls = requests.map((line) => decodeCall(JSON.parse(line)));
  expect(calls.map(({ method }) => method)).toContain("thread/resume");
  const resumedTurn = calls.findLast(({ method }) => method === "turn/start");
  expect(JSON.stringify(resumedTurn?.params)).toContain(
    "Maia Node restarted, turn resumed",
  );
};

const decodeTaken = Schema.decodeUnknownSync(
  Schema.Struct({
    resume: Schema.optional(Schema.String),
    text: Schema.String,
    uuid: Schema.optional(Schema.String),
  }),
);

/**
 * Claude reopens its thread by ID and takes the resume marker as a new
 * message: it never carries a UUID the thread already holds, which Claude
 * would take for the message it already has.
 */
const expectClaudeTookNote = ({ requests }: RestartResult): void => {
  const taken = requests.map((line) => decodeTaken(JSON.parse(line)));
  expect(taken.map(({ text }) => text)).toEqual([
    expect.stringContaining("Stream a long answer."),
    expect.stringContaining("Maia Node restarted, turn resumed"),
  ]);
  const [first, note] = taken;
  expect(first?.resume).toBeUndefined();
  expect(note?.resume).toEqual(expect.any(String));
  expect(first?.uuid).toEqual(expect.any(String));
  expect(note?.uuid).not.toBe(first?.uuid);
};

/** The turn ends as cut once: one failure, one interrupted completion, its output kept. */
const expectSettledOnce = ({ events, stream, turns }: RestartResult): void => {
  expect(turns.map(({ state }) => state)).toEqual(["outcome-unknown"]);
  expect(
    events.filter(({ eventType }) => eventType === "turn.failed"),
  ).toHaveLength(1);
  expect(
    stream
      .filter(({ type }) => type.startsWith("turn."))
      .map(({ resumed, status, type }) => [type, status ?? resumed]),
  ).toEqual([
    ["turn.started", undefined],
    ["turn.completed", "interrupted"],
  ]);
  const items = stream.filter(({ type }) => type === "item.completed");
  expect(items.map(({ status }) => status)).toEqual(["interrupted"]);
  expect(items[0]?.item?.text).toContain("chunk 10;");
};

describe("A turn that runs while the Node restarts", () => {
  it.live(
    "continues as the same turn, with its output and one completion",
    () =>
      runRestart(
        Effect.map(restartWhileStreaming("codex-cli"), (result) => {
          expectJournal(result, expectOneTurn(result));
          expectHarnessResumed(result);
        }),
      ),
    RESTART_TIMEOUT_MILLISECONDS,
  );

  it.live(
    "continues as the same turn on Claude, whose note reaches Claude as a new message",
    () =>
      runRestart(
        Effect.map(restartWhileStreaming("claude-code"), (result) => {
          expectOneTurn(result);
          expectClaudeTookNote(result);
        }),
      ),
    RESTART_TIMEOUT_MILLISECONDS,
  );

  it.live(
    "settles the turn as cut, once, when no automatic resume may go",
    () =>
      runRestart(
        Effect.map(restartWhileStreaming("codex-cli"), expectSettledOnce).pipe(
          Effect.provideService(CurrentNodeSettings, {
            ...defaultNodeSettings,
            autoResumeLimit: 0,
          }),
        ),
      ),
    RESTART_TIMEOUT_MILLISECONDS,
  );
});

const turnRecords = ({ stream }: RestartResult) =>
  stream
    .filter(({ type }) => type.startsWith("turn."))
    .map(({ status, type }) => [type, status]);

describe("A turn whose agent process is killed while it runs", () => {
  it.live(
    "continues as the same turn, with its output, the note and one completion",
    () =>
      runRestart(
        Effect.map(killAgentWhileStreaming, (result) => {
          const { events, requests, stream, turns } = result;
          expect(turns.map(({ resumes, state }) => [state, resumes])).toEqual([
            ["completed", 1],
          ]);
          expect(events.map(({ eventType }) => eventType)).toEqual([
            "turn.queued",
            "turn.dispatching",
            "turn.started",
            "turn.queued",
            "turn.dispatching",
            "turn.started",
            "turn.completed",
          ]);
          expect(turnRecords(result)).toEqual([
            ["turn.started", undefined],
            ["turn.started", undefined],
            ["turn.completed", "completed"],
          ]);
          const items = stream.filter(({ type }) => type === "item.completed");
          expect(items.map(({ status }) => status)).toEqual([
            "interrupted",
            "completed",
          ]);
          expect(items[0]?.item?.text).toContain("chunk 10;");
          expect(items[1]?.item?.text).toBe("streamed 80 chunks");
          const note = requests.findLast((line) =>
            line.includes('"turn/start"'),
          );
          expect(note).toContain("Agent restarted, turn resumed");
          expect(
            requests.some((line) => line.includes('"thread/resume"')),
          ).toBe(true);
        }),
      ),
    RESTART_TIMEOUT_MILLISECONDS,
  );

  it.live(
    "settles the turn as cut, once, when automatic resumes are off",
    () =>
      runRestart(
        Effect.map(killAgentWhileStreaming, (result) => {
          expect(result.turns.map(({ state }) => state)).toEqual([
            "outcome-unknown",
          ]);
          expect(
            result.events.filter(
              ({ eventType }) => eventType === "turn.failed",
            ),
          ).toHaveLength(1);
          expect(turnRecords(result)).toEqual([
            ["turn.started", undefined],
            ["turn.completed", "failed"],
          ]);
        }).pipe(
          Effect.provideService(CurrentNodeSettings, {
            ...defaultNodeSettings,
            autoResumeLimit: 0,
          }),
        ),
      ),
    RESTART_TIMEOUT_MILLISECONDS,
  );
});
