import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, URL } from "node:url";

import { it } from "@effect/vitest";
import {
  type GoalTransitionParameters,
  SESSION_STREAM_SCHEMA_VERSION,
  sessionStreamRecordSchema,
} from "@maiaos/protocol";
import { Effect, Option, Schema, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { listAggregateEvents } from "../events/index.js";
import {
  type GoalDatabaseOperations,
  type GoalRequest,
  makeGoalDatabaseOperations,
} from "../goal/index.js";
import { makePreviewProofs } from "../session/preview-proof/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";
import {
  makeMigratedTestDatabaseFile,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../testing/database.js";

import { readDriftFacts } from "./facts.js";
import {
  DRIFT_RULES_VERSION,
  DRIFT_SWEEP_INTERVAL_MILLISECONDS,
} from "./rules.js";
import { sweepDriftStates } from "./store.js";

/** One step of a recorded Session, at a minute after the set starts: ids and kinds alone. */
const stepSchema = Schema.Struct({
  approval: Schema.optional(Schema.String),
  at: Schema.Int,
  do: Schema.Literals([
    "approval",
    "down",
    "goal",
    "interaction",
    "item",
    "mark",
    "move",
    "restart",
    "session",
    "stop",
    "turn",
    "turns",
    "update",
    "work",
  ]),
  every: Schema.optional(Schema.Int),
  interaction: Schema.optional(Schema.String),
  item: Schema.optional(Schema.String),
  kind: Schema.optional(
    Schema.Literals(["command", "file_change", "tool_call"]),
  ),
  line: Schema.optional(Schema.Int),
  lines: Schema.optional(Schema.Int),
  parent: Schema.optional(Schema.String),
  session: Schema.optional(Schema.String),
  state: Schema.optional(Schema.String),
  to: Schema.optional(Schema.Int),
  turn: Schema.optional(Schema.String),
});
type Step = typeof stepSchema.Type;

const scenarioSchema = Schema.Struct({
  end: Schema.Int,
  events: Schema.Array(stepSchema),
  expect: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["drift", "stall", "waiting"]),
      onset: Schema.Int,
      session: Schema.String,
    }),
  ),
  name: Schema.String,
});
type Scenario = typeof scenarioSchema.Type;

const replaySet = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      format: Schema.Literal("maia.drift-replay/v1"),
      note: Schema.String,
      rulesVersion: Schema.Int,
      scenarios: Schema.Array(scenarioSchema),
      startsAt: Schema.String,
    }),
  ),
)(
  readFileSync(
    fileURLToPath(new URL("fixtures/replay-set.json", import.meta.url)),
    "utf8",
  ),
);

const MINUTE = DRIFT_SWEEP_INTERVAL_MILLISECONDS;
const START = Date.parse(replaySet.startsAt);
const timeOf = (minute: number): number => START + minute * MINUTE;
const iso = (minute: number): string => new Date(timeOf(minute)).toISOString();
const absent = Option.getOrNull(Option.none());

const minutesOf = (step: Step, every: number): number[] =>
  Array.from(
    { length: Math.floor(((step.to ?? step.at) - step.at) / every) + 1 },
    (_, index) => step.at + index * every,
  );

/** Expands `work` (one completed item a minute) and `turns` (a one-minute turn every `every` minutes). */
const expand = (step: Step): Step[] => {
  if (step.do === "work")
    return minutesOf(step, 1).flatMap((at) =>
      ["started", "completed"].map((state) => ({
        ...step,
        at,
        do: "item" as const,
        item: `item_${step.turn ?? ""}_${String(at)}`,
        state,
      })),
    );
  if (step.do !== "turns") return [step];
  return minutesOf(step, step.every ?? 1).flatMap((at) => {
    const base = { session: step.session, turn: `turn_${String(at)}` };
    return [
      { ...base, at, do: "turn" as const, state: "running" },
      ...expand({ ...base, at, do: "work", kind: "command" }),
      { ...base, at: at + 1, do: "turn" as const, state: "completed" },
    ];
  });
};

const ITEMS: ReadonlyMap<Step["kind"], unknown> = new Map<
  Step["kind"],
  unknown
>([
  ["command", { command: "<command>", kind: "command" }],
  [
    "file_change",
    { changes: [{ change: "update", path: "<path>" }], kind: "file_change" },
  ],
  ["tool_call", { kind: "tool_call", name: "<tool>" }],
]);

type Replay = {
  database: DatabaseSync;
  down: boolean;
  goals: GoalDatabaseOperations;
  readonly path: string;
  readonly raised: Map<string, number>;
  watchingSince: number;
};

const required = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`The replay step needs ${what}.`);
  return value;
};

const openGoals = (database: DatabaseSync) =>
  Effect.map(Semaphore.make(1), (semaphore) =>
    makeGoalDatabaseOperations({
      database,
      previewProofs: makePreviewProofs(),
      semaphore,
    }),
  );

/** Appends one durable stream record the way the stream hub stores it. */
const appendRecord = (
  replay: Replay,
  step: Step,
  fields: Readonly<Record<string, unknown>>,
): void => {
  const sessionId = required(step.session, "a Session");
  const head = replay.database
    .prepare(
      "SELECT COUNT(*) AS head FROM session_stream_records WHERE session_id = ?",
    )
    .get(sessionId)?.head;
  const record = sessionStreamRecordSchema.parse({
    epoch: "epoch_01",
    recordedAt: iso(step.at),
    schemaVersion: SESSION_STREAM_SCHEMA_VERSION,
    sequence: Number(head) + 1,
    sessionId,
    turnId: required(step.turn, "a turn"),
    ...fields,
  });
  replay.database
    .prepare(
      `INSERT INTO session_stream_records(session_id, sequence, record_type,
         turn_id, item_id, epoch, record_json, recorded_at)
       VALUES (?, ?, ?, ?, ?, 'epoch_01', ?, ?)`,
    )
    .run(
      sessionId,
      record.sequence,
      record.type,
      record.turnId,
      "itemId" in record ? record.itemId : absent,
      JSON.stringify(record),
      record.recordedAt,
    );
};

/** A Claude Code Session bound to its executor, as a launch leaves it, under its parent when it has one. */
const sessionStep = (replay: Replay, step: Step, session: string): void => {
  const { database } = replay;
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT OR IGNORE INTO connections(connection_id, name, executor, config_root_kind,
         config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
       VALUES ('connection_claude', 'claude-code', 'claude-code', 'system-default', NULL,
         'enabled', 8, 1, ?, ?)`,
    )
    .run(sessionTestRecordedAt, sessionTestRecordedAt);
  database
    .prepare(
      `INSERT INTO session_executor_bindings(session_id, executor, connection_id, created_at)
       VALUES (?, 'claude-code', 'connection_claude', ?)`,
    )
    .run(session, sessionTestRecordedAt);
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES (?, 'workspace_01', 1, 'codex', 'codex', 'running', 1, ?, ?)`,
    )
    .run(session, iso(step.at), iso(step.at));
  database.exec("PRAGMA foreign_keys = ON");
  if (step.parent !== undefined)
    database
      .prepare(
        `INSERT INTO session_spawns(child_session_id, parent_session_id, harness,
           command_id, created_at) VALUES (?, ?, 'maia-agent', ?, ?)`,
      )
      .run(session, step.parent, `command_spawn_${session}`, iso(step.at));
};

const turnStep = (replay: Replay, step: Step, session: string): void => {
  const turn = required(step.turn, "a turn");
  const state = required(step.state, "a turn state");
  const now = iso(step.at);
  const { database } = replay;
  if (state === "running") {
    database
      .prepare(
        `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest,
           result_json, event_cursor, created_at, actor_id, target_type, target_id)
         VALUES (?, ?, 'turn.send', 'digest', '{}', 0, ?, 'actor_local_user', 'session', ?)`,
      )
      .run(`command_${turn}`, `receipt_${turn}`, now, session);
    database
      .prepare(
        `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
           runtime_turn_id, revision, session_revision, created_at, updated_at)
         VALUES (?, ?, ?, 'running', '<prompt>', ?, 1, 1, ?, ?)`,
      )
      .run(turn, session, `command_${turn}`, turn, now, now);
    appendRecord(replay, step, { type: "turn.started" });
    return;
  }
  database
    .prepare(
      `UPDATE session_turns SET state = ?, updated_at = ?,
         response_text = CASE WHEN ? = 'completed' THEN '<response>' END
       WHERE turn_id = ?`,
    )
    .run(state, now, state, turn);
  appendRecord(replay, step, { status: state, type: "turn.completed" });
};

const interactionStep = (replay: Replay, step: Step, session: string) => {
  const interactionId = required(step.interaction, "an interaction");
  const now = iso(step.at);
  replay.database
    .prepare(
      `INSERT INTO interactions(interaction_id, project_id, session_id, actor_id,
         created_at, expires_at, record_json)
       VALUES (?, 'project_01', ?, 'actor_local_user', ?, NULL, ?)`,
    )
    .run(
      interactionId,
      session,
      now,
      JSON.stringify({
        activationId: absent,
        answeredAt: absent,
        createdAt: now,
        expiresAt: absent,
        interactionId,
        lifecycleStatus: "pending",
        projectId: "project_01",
        requestingActorId: "actor_local_user",
        revision: "1",
        schemaVersion: "maia.interaction/v1",
        sessionId: session,
        wakeDisposition: "record-only",
      }),
    );
};

const approvalStep = (replay: Replay, step: Step, session: string) => {
  const approval = required(step.approval, "an approval");
  const status = required(step.state, "an approval state");
  if (status !== "pending") {
    replay.database
      .prepare("UPDATE session_approvals SET status = ? WHERE approval_id = ?")
      .run(status, approval);
    return;
  }
  replay.database
    .prepare(
      `INSERT INTO session_approvals(approval_id, session_id, turn_id, kind, status,
         record_json, created_at, expires_at)
       VALUES (?, ?, ?, 'command', 'pending', '{}', ?, ?)`,
    )
    .run(approval, session, step.turn ?? "", iso(step.at), iso(step.at + 120));
};

/** A person changes the goal through the Node's goal operations, at the current revision. */
const goalRequest = (
  step: Step,
  session: string,
  expectedRevision: string,
): GoalRequest => {
  const commandId = `command_${step.do}_${session}_${String(step.at)}`;
  const parameters = { commandId, sessionId: session };
  if (step.do === "goal")
    return {
      method: "goal.set",
      parameters: {
        ...parameters,
        dod: Array.from(
          { length: required(step.lines, "lines") },
          (_, index) => `Line ${String(index + 1)}.`,
        ),
        text: "<goal>",
      },
    };
  if (step.do === "mark")
    return {
      method: "goal.mark",
      parameters: {
        ...parameters,
        evidence: "<evidence>",
        expectedRevision,
        line: required(step.line, "a line"),
      },
    };
  if (step.do === "move")
    return {
      method: "goal.transition",
      parameters: {
        ...parameters,
        expectedRevision,
        state: required(
          step.state,
          "a state",
        ) as GoalTransitionParameters["state"],
      },
    };
  return {
    method: "goal.update",
    parameters: { ...parameters, expectedRevision, text: "<goal 2>" },
  };
};

const goalStep = (replay: Replay, step: Step, session: string) => {
  const revision = replay.database
    .prepare("SELECT revision FROM session_goals WHERE session_id = ?")
    .get(session)?.revision;
  return Effect.asVoid(
    replay.goals.executeGoalRequest(
      "actor_local_user",
      goalRequest(step, session, String(revision)),
    ),
  );
};

const restartStep = (replay: Replay, step: Step) =>
  Effect.gen(function* () {
    replay.database.close();
    replay.database = new DatabaseSync(replay.path);
    configureDatabase(replay.database);
    replay.goals = yield* openGoals(replay.database);
    replay.watchingSince = timeOf(step.at);
    replay.down = false;
  });

type Write = (replay: Replay, step: Step, session: string) => void;

const WRITES: ReadonlyMap<Step["do"], Write> = new Map<Step["do"], Write>([
  ["approval", approvalStep],
  [
    "down",
    (replay) => {
      replay.down = true;
    },
  ],
  ["interaction", interactionStep],
  [
    "item",
    (replay, step) => {
      appendRecord(replay, step, {
        item: ITEMS.get(step.kind),
        itemId: required(step.item, "an item"),
        ...(step.state === "completed" ? { status: "completed" } : {}),
        type: step.state === "completed" ? "item.completed" : "item.started",
      });
    },
  ],
  ["session", sessionStep],
  [
    "stop",
    (replay, _step, session) => {
      replay.database
        .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
        .run(session);
    },
  ],
  ["turn", turnStep],
]);

const GOAL_STEPS: ReadonlySet<Step["do"]> = new Set([
  "goal",
  "mark",
  "move",
  "update",
]);

/** Applies one step to the Node's database the way the Node's own writers leave it. */
const applyStep = (replay: Replay, step: Step) => {
  const session = step.session ?? "";
  if (step.do === "restart") return restartStep(replay, step);
  if (GOAL_STEPS.has(step.do)) return goalStep(replay, step, session);
  const write = required(WRITES.get(step.do), `a writer for ${step.do}`);
  return Effect.sync(() => {
    write(replay, step, session);
  });
};

/** Runs one sweep of a running Node and keeps the minute each drift state row first appears. */
const sweep = (replay: Replay, minute: number): void => {
  if (replay.down) return;
  const pass = (after: string): void => {
    const next = sweepDriftStates(replay.database, {
      after,
      now: iso(minute),
      watchingSince: replay.watchingSince,
    });
    if (next !== "") pass(next);
  };
  pass("");
  replay.database
    .prepare("SELECT session_id AS sessionId, kind FROM session_drift_states")
    .all()
    .forEach(({ kind, sessionId }) => {
      const key = `${String(sessionId)}:${String(kind)}`;
      if (!replay.raised.has(key)) replay.raised.set(key, minute);
    });
};

const temporaryDirectory = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "maia-drift-"))),
  (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
);

/** Replays a scenario on a Node database file under a test clock that sweeps once a minute. */
const replayAndRead = <T>(
  scenario: Scenario,
  read: (database: DatabaseSync) => T,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = join(yield* temporaryDirectory, "maia.sqlite");
      const database = makeMigratedTestDatabaseFile(
        path,
        sessionTestRecordedAt,
      );
      seedSessionTestWorkspace(database, {
        projectId: "project_01",
        revision: 2n,
        workspaceId: "workspace_01",
      });
      const state: Replay = {
        database,
        down: false,
        goals: yield* openGoals(database),
        path,
        raised: new Map(),
        watchingSince: START,
      };
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          state.database.close();
        }),
      );
      const steps = scenario.events
        .flatMap(expand)
        .toSorted((left, right) => left.at - right.at);
      yield* Effect.forEach(
        Array.from({ length: scenario.end + 1 }, (_, minute) => minute),
        (minute) =>
          Effect.gen(function* () {
            yield* TestClock.setTime(timeOf(minute));
            yield* Effect.forEach(
              steps.filter(({ at }) => at === minute),
              (step) => applyStep(state, step),
              { discard: true },
            );
            sweep(state, minute);
          }),
        { discard: true },
      );
      return { raised: state.raised, read: read(state.database) };
    }),
  );

const replay = (scenario: Scenario) =>
  Effect.map(
    replayAndRead(scenario, () => scenario.name),
    ({ raised }) => raised,
  );

type Outcome = {
  /** States raised that the scenario does not expect, or raised before their onset. */
  readonly falseAlarms: readonly string[];
  /** Minutes from each expected state's onset to its detection; `missed` when never raised. */
  readonly latencies: Readonly<Record<string, "missed" | number>>;
  readonly name: string;
};

const outcomeOf = (
  scenario: Scenario,
  raised: ReadonlyMap<string, number>,
): Outcome => {
  const expected = new Map(
    scenario.expect.map((label) => [`${label.session}:${label.kind}`, label]),
  );
  return {
    falseAlarms: [...raised.entries()]
      .filter(
        ([key, minute]) =>
          !expected.has(key) || minute < (expected.get(key)?.onset ?? 0),
      )
      .map(([key, minute]) => `${key}@${String(minute)}`),
    latencies: Object.fromEntries(
      [...expected].map(([key, { onset }]) => {
        const minute = raised.get(key);
        return [key, minute === undefined ? "missed" : minute - onset];
      }),
    ),
    name: scenario.name,
  };
};

const KPI_DETECTION_MINUTES = 5;
const KPI_FALSE_ALARM_RATE = 0.05;

describe("goal-drift detection on the recorded replay set", () => {
  it.effect(
    "detects every drifting, stalled and waiting Session within 5 minutes, with at most 5% false alarms",
    () =>
      Effect.gen(function* () {
        expect(replaySet.rulesVersion).toBe(DRIFT_RULES_VERSION);
        const outcomes = yield* Effect.forEach(
          replaySet.scenarios,
          (scenario) =>
            Effect.map(replay(scenario), (raised) =>
              outcomeOf(scenario, raised),
            ),
        );
        const labels = replaySet.scenarios.flatMap(
          (scenario) => scenario.expect,
        );
        expect(new Set(labels.map(({ kind }) => kind))).toEqual(
          new Set(["drift", "stall", "waiting"]),
        );
        expect(outcomes.length).toBeGreaterThanOrEqual(20);

        const late = outcomes.flatMap(({ latencies, name }) =>
          Object.entries(latencies)
            .filter(
              ([, latency]) =>
                latency === "missed" || latency > KPI_DETECTION_MINUTES,
            )
            .map(([key, latency]) => `${name} ${key}: ${String(latency)}`),
        );
        expect(late).toEqual([]);

        const alarms = outcomes.flatMap(({ falseAlarms, name }) =>
          falseAlarms.length === 0
            ? []
            : [`${name}: ${falseAlarms.join(", ")}`],
        );
        expect(
          alarms.length / outcomes.length,
          alarms.join("; "),
        ).toBeLessThanOrEqual(KPI_FALSE_ALARM_RATE);
      }),
    120_000,
  );

  it.effect(
    "reads a Session that waits for a person as waiting alone, never as a stall",
    () =>
      Effect.gen(function* () {
        const waiting = replaySet.scenarios.filter(({ expect: labels }) =>
          labels.some(({ kind }) => kind === "waiting"),
        );
        expect(waiting.length).toBeGreaterThanOrEqual(3);
        const raised = yield* Effect.forEach(waiting, (scenario) =>
          Effect.map(replay(scenario), (states) => [
            scenario.name,
            [...states.keys()].toSorted(),
          ]),
        );
        expect(raised).toEqual(
          waiting.map(({ expect: labels, name }) => [
            name,
            labels.map(({ kind, session }) => `${session}:${kind}`).toSorted(),
          ]),
        );
      }),
    120_000,
  );

  it.effect(
    "raises nothing for an on-goal Session or any edge case a false alarm would come from",
    () =>
      Effect.gen(function* () {
        const quiet = replaySet.scenarios.filter(
          (scenario) => scenario.expect.length === 0,
        );
        expect(quiet.map(({ name }) => name)).toEqual(
          expect.arrayContaining([
            "on-goal-steady",
            "long-running-build",
            "paused-goal",
            "session-without-goal",
            "child-works-parent-holds-goal",
            "restart-mid-turn-resumed",
            "restart-between-turns",
          ]),
        );
        const raised = yield* Effect.forEach(quiet, (scenario) =>
          Effect.map(replay(scenario), (states) =>
            [...states.keys()].map((key) => `${scenario.name} ${key}`),
          ),
        );
        expect(raised.flat()).toEqual([]);
      }),
    120_000,
  );
});

const driftEvents = (database: DatabaseSync, sessionId = "session_a") =>
  listAggregateEvents(database, {
    afterAggregateSequence: "0",
    aggregateId: sessionId,
    aggregateType: "session-drift",
    limit: 50,
  }).map(({ eventType, payloadJson, recordedAt }) => ({
    eventType,
    payload: Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
    )(payloadJson),
    recordedAt,
  }));

const stallScenario = (
  name: string,
  end: number,
  after: readonly Step[],
): Scenario => ({
  end,
  events: [
    { at: 0, do: "session", session: "session_a" },
    { at: 0, do: "goal", lines: 2, session: "session_a" },
    {
      at: 1,
      do: "turn",
      session: "session_a",
      state: "running",
      turn: "turn_a1",
    },
    {
      at: 2,
      do: "work",
      kind: "command",
      session: "session_a",
      to: 9,
      turn: "turn_a1",
    },
    {
      at: 10,
      do: "turn",
      session: "session_a",
      state: "completed",
      turn: "turn_a1",
    },
    ...after,
  ],
  expect: [],
  name,
});

describe("goal-drift states in the Node journal", () => {
  it.effect(
    "journals one drift.raised per state and one drift.settled once the Session is back on goal, with ids and kinds alone",
    () =>
      Effect.gen(function* () {
        const { read } = yield* replayAndRead(
          stallScenario("back-on-goal", 30, [
            {
              at: 20,
              do: "turn",
              session: "session_a",
              state: "running",
              turn: "turn_a2",
            },
          ]),
          driftEvents,
        );
        const payload = { kind: "stall", rule: "S1", sessionId: "session_a" };
        expect(read).toEqual([
          { eventType: "drift.raised", payload, recordedAt: iso(13) },
          { eventType: "drift.settled", payload, recordedAt: iso(20) },
        ]);
        read.forEach((event) => {
          expect(Object.keys(event.payload).toSorted()).toEqual([
            "kind",
            "rule",
            "sessionId",
          ]);
        });
      }),
    120_000,
  );

  it.effect(
    "raises nothing twice across a restart and journals nothing while nothing changes",
    () =>
      Effect.gen(function* () {
        const { read } = yield* replayAndRead(
          stallScenario("restart-holds-the-state", 40, [
            { at: 15, do: "down" },
            { at: 18, do: "restart" },
          ]),
          (database) => ({
            events: driftEvents(database).map(({ eventType }) => eventType),
            rows: database
              .prepare(
                "SELECT kind, raised_at AS raisedAt FROM session_drift_states",
              )
              .all(),
          }),
        );
        expect(read).toEqual({
          events: ["drift.raised"],
          rows: [{ kind: "stall", raisedAt: iso(13) }],
        });
      }),
    120_000,
  );

  it.effect(
    "settles a state once its goal pauses",
    () =>
      Effect.gen(function* () {
        const { read } = yield* replayAndRead(
          stallScenario("paused-settles", 25, [
            { at: 20, do: "move", session: "session_a", state: "paused" },
          ]),
          (database) => driftEvents(database).map(({ eventType }) => eventType),
        );
        expect(read).toEqual(["drift.raised", "drift.settled"]);
      }),
    120_000,
  );

  it.effect(
    "reads the watched goals in bounded pages, in Session order",
    () =>
      Effect.gen(function* () {
        const { read } = yield* replayAndRead(
          {
            end: 0,
            events: ["session_a", "session_b"].flatMap((session) => [
              { at: 0, do: "session" as const, session },
              { at: 0, do: "goal" as const, lines: 1, session },
            ]),
            expect: [],
            name: "two-goals",
          },
          (database) => {
            const first = readDriftFacts(database, iso(0), {
              after: "",
              limit: 1,
            });
            const second = readDriftFacts(database, iso(0), {
              after: first.next,
              limit: 1,
            });
            return [first, second].map(({ facts, next }) => ({
              holders: facts.map(({ holderId }) => holderId),
              next,
            }));
          },
        );
        expect(read).toEqual([
          { holders: ["session_a"], next: "session_a" },
          { holders: ["session_b"], next: "session_b" },
        ]);
      }),
    120_000,
  );
});

const itemRowSchema = Schema.Struct({
  createdAt: Schema.String,
  itemId: Schema.String,
  sessionId: Schema.String,
  state: Schema.String,
  updatedAt: Schema.String,
});

/** The `goal_drift` inbox items, oldest first, with the events of each. */
const goalDriftItems = (database: DatabaseSync) =>
  Schema.decodeUnknownSync(Schema.Array(itemRowSchema))(
    database
      .prepare(
        `SELECT item_id AS itemId, session_id AS sessionId, state,
           created_at AS createdAt, updated_at AS updatedAt
         FROM inbox_items WHERE kind = 'goal_drift' ORDER BY created_at`,
      )
      .all(),
  ).map(({ itemId, ...item }) => ({
    ...item,
    events: listAggregateEvents(database, {
      afterAggregateSequence: "0",
      aggregateId: itemId,
      aggregateType: "inbox_item",
      limit: 10,
    }).map(({ eventType, payloadJson }) => ({
      eventType,
      payload: Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
      )(payloadJson),
    })),
  }));

const backOnGoal: readonly Step[] = [
  {
    at: 20,
    do: "turn",
    session: "session_a",
    state: "running",
    turn: "turn_a2",
  },
];

describe("goal-drift inbox items", () => {
  it.effect(
    "posts one goal_drift item when a stall is raised and settles it once the Session is back on goal, with ids and kinds alone",
    () =>
      Effect.gen(function* () {
        const { read } = yield* replayAndRead(
          stallScenario("item-back-on-goal", 30, backOnGoal),
          goalDriftItems,
        );
        expect(read).toEqual([
          {
            createdAt: iso(13),
            events: [
              {
                eventType: "inbox.posted",
                payload: {
                  kind: "goal_drift",
                  principalId: "actor_local_user",
                  sessionId: "session_a",
                },
              },
              {
                eventType: "inbox.settled",
                payload: { by: "drift", sessionId: "session_a" },
              },
            ],
            sessionId: "session_a",
            state: "settled",
            updatedAt: iso(20),
          },
        ]);
      }),
    120_000,
  );

  it.effect(
    "keeps one item across sweeps and a restart, and posts a new one for a later stall",
    () =>
      Effect.gen(function* () {
        const { read } = yield* replayAndRead(
          stallScenario("item-restart-and-again", 40, [
            { at: 15, do: "down" },
            { at: 18, do: "restart" },
            ...backOnGoal,
            {
              at: 21,
              do: "turn",
              session: "session_a",
              state: "completed",
              turn: "turn_a2",
            },
          ]),
          (database) =>
            goalDriftItems(database).map(({ createdAt, events, state }) => ({
              createdAt,
              events: events.map(({ eventType }) => eventType),
              state,
            })),
        );
        expect(read).toEqual([
          {
            createdAt: iso(13),
            events: ["inbox.posted", "inbox.settled"],
            state: "settled",
          },
          { createdAt: iso(24), events: ["inbox.posted"], state: "open" },
        ]);
      }),
    120_000,
  );

  it.effect(
    "posts an item for each stalled or drifting Session of the replay set and none for a waiting or on-goal one",
    () =>
      Effect.gen(function* () {
        const posted = yield* Effect.forEach(replaySet.scenarios, (scenario) =>
          Effect.map(replayAndRead(scenario, goalDriftItems), ({ read }) => [
            scenario.name,
            [...new Set(read.map(({ sessionId }) => sessionId))].toSorted(),
          ]),
        );
        expect(posted).toEqual(
          replaySet.scenarios.map(({ expect: labels, name }) => [
            name,
            [
              ...new Set(
                labels
                  .filter(({ kind }) => kind !== "waiting")
                  .map(({ session }) => session),
              ),
            ].toSorted(),
          ]),
        );
      }),
    120_000,
  );

  it("holds one unsettled goal_drift item per Session in the store", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, LATEST_SCHEMA_VERSION, sessionTestRecordedAt);
    const insert = (itemId: string, state: string) => () =>
      database
        .prepare(
          `INSERT INTO inbox_items(item_id, principal_id, kind, state, session_id,
             created_at, updated_at)
           VALUES (?, 'actor_local_user', 'goal_drift', ?, 'session_a', ?, ?)`,
        )
        .run(
          `inbox_${itemId.repeat(32)}`,
          state,
          sessionTestRecordedAt,
          sessionTestRecordedAt,
        );
    expect(insert("a", "settled")).not.toThrow();
    expect(insert("b", "open")).not.toThrow();
    expect(insert("c", "open")).toThrow(/UNIQUE/u);
    database.close();
  });
});
