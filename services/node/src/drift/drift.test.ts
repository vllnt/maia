import { readFileSync, writeFileSync } from "node:fs";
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
import { Config, Effect, Option, Schema, Semaphore } from "effect";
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
} from "../testing/database/index.js";

import { readDriftFacts } from "./facts.js";
import {
  DRIFT_RULES_VERSION,
  DRIFT_STALL_AFTER_MILLISECONDS,
  DRIFT_SWEEP_INTERVAL_MILLISECONDS,
  DRIFT_WAITING_AFTER_MILLISECONDS,
} from "./rules.js";
import { MAX_DRIFT_GOALS_PER_SWEEP, sweepDriftStates } from "./store.js";

/**
 * One step of a Session's timeline, at a minute after the set starts: ids,
 * kinds and minutes alone. The recorder writes `session`, `row`, `record`,
 * `approval`, the goal steps, `stop`, `down`, `restart` and `work`; the other
 * verbs are shorthand for the tests of this file.
 */
const stepSchema = Schema.Struct({
  approval: Schema.optional(Schema.String),
  at: Schema.Int,
  /** Who sent the turn: a person, the Node resuming a turn its stop cut, or a Session under its own credential. */
  by: Schema.optional(Schema.Literals(["node", "person", "session"])),
  do: Schema.Literals([
    "approval",
    "dismiss",
    "down",
    "goal",
    "interaction",
    "item",
    "mark",
    "move",
    "record",
    "restart",
    "row",
    "session",
    "stop",
    "turn",
    "turns",
    "update",
    "work",
  ]),
  every: Schema.optional(Schema.Int),
  /** The minute an approval expires at. */
  expires: Schema.optional(Schema.Int),
  interaction: Schema.optional(Schema.String),
  item: Schema.optional(Schema.String),
  kind: Schema.optional(
    Schema.Literals([
      "approval_request",
      "command",
      "file_change",
      "tool_call",
    ]),
  ),
  line: Schema.optional(Schema.Int),
  lines: Schema.optional(Schema.Int),
  parent: Schema.optional(Schema.String),
  session: Schema.optional(Schema.String),
  state: Schema.optional(Schema.String),
  to: Schema.optional(Schema.Int),
  turn: Schema.optional(Schema.String),
  type: Schema.optional(
    Schema.Literals([
      "item.completed",
      "item.started",
      "turn.completed",
      "turn.started",
    ]),
  ),
});
type Step = typeof stepSchema.Type;

type Scenario = {
  readonly end: number;
  readonly events: readonly Step[];
  readonly name: string;
};

/** What a recorded Session is: on goal, or drifting, stalled or waiting from the `onset` minute. */
const labelSchema = Schema.Struct({
  is: Schema.Literals(["drifting", "on-goal", "stalled", "waiting"]),
  /** The `goal_drift` items the Session posts over the scenario, when the label pins the count. */
  items: Schema.optional(Schema.Int),
  onset: Schema.optional(Schema.Int),
  session: Schema.String,
});
type Label = typeof labelSchema.Type;

const recordedScenarioSchema = Schema.Struct({
  end: Schema.Int,
  events: Schema.Array(stepSchema),
  name: Schema.String,
  sessions: Schema.Array(labelSchema),
});
type RecordedScenario = typeof recordedScenarioSchema.Type;

const START_AT = "2026-11-20T09:00:00.000Z";

/** The recorded replay set: the recorder's output, read once. */
const replaySet = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      format: Schema.Literal("maia.drift-replay/v2"),
      note: Schema.String,
      rulesVersion: Schema.Int,
      scenarios: Schema.Array(recordedScenarioSchema),
      startsAt: Schema.Literal(START_AT),
    }),
  ),
  { onExcessProperty: "error" },
)(
  readFileSync(
    fileURLToPath(new URL("fixtures/replay-set.json", import.meta.url)),
    "utf8",
  ),
);

const MINUTE = DRIFT_SWEEP_INTERVAL_MILLISECONDS;
const START = Date.parse(START_AT);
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
    return minutesOf(step, step.every ?? 1).flatMap((at) =>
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
    const base = {
      ...(step.by === undefined ? {} : { by: step.by }),
      session: step.session,
      turn: `turn_${String(at)}`,
    };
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
  ["approval_request", { kind: "approval_request", summary: "<approval>" }],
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
  /** The minute the Node last started: its first sweep comes one minute later. */
  startedAt: number;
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
  replay: Pick<Replay, "database">,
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

/** One stream record of a recorded type: a turn's start or end, or an item's. */
const recordStep = (replay: Pick<Replay, "database">, step: Step): void => {
  const type = required(step.type, "a record type");
  const status = { status: step.state ?? "completed" };
  if (type === "turn.started") appendRecord(replay, step, { type });
  else if (type === "turn.completed")
    appendRecord(replay, step, { ...status, type });
  else
    appendRecord(replay, step, {
      item: ITEMS.get(step.kind),
      itemId: required(step.item, "an item"),
      ...(type === "item.completed" ? status : {}),
      type,
    });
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

/** The columns the turn table demands of each state: the runtime's turn, the response and the failure. */
const turnColumns = (state: string, turn: string) => ({
  failure: new Map([
    ["failed", "runtime_failed"],
    ["outcome-unknown", "runtime_exited"],
  ]).get(state),
  response: state === "completed" ? "<response>" : undefined,
  runtime: ["completed", "interrupted", "running"].includes(state)
    ? turn
    : undefined,
});

/** The actor of a turn's receipt by its sender; a person's is the default. */
const ACTORS: ReadonlyMap<Step["by"], string> = new Map<Step["by"], string>([
  ["node", "node"],
  ["session", "actor_session"],
]);

/** A turn's row in one state, as the turn write owner leaves it: the first step of a turn creates it with its sender's receipt. */
const rowStep = (replay: Replay, step: Step, session: string): void => {
  const turn = required(step.turn, "a turn");
  const state = required(step.state, "a turn state");
  const now = iso(step.at);
  const { database } = replay;
  const { failure, response, runtime } = turnColumns(state, turn);
  const exists =
    database
      .prepare("SELECT 1 FROM session_turns WHERE turn_id = ?")
      .get(turn) !== undefined;
  if (exists) {
    database
      .prepare(
        `UPDATE session_turns SET state = ?, updated_at = ?, runtime_turn_id = ?,
           response_text = ?, failure_reason = ? WHERE turn_id = ?`,
      )
      .run(
        state,
        now,
        runtime ?? absent,
        response ?? absent,
        failure ?? absent,
        turn,
      );
    return;
  }
  database
    .prepare(
      `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest,
         result_json, event_cursor, created_at, actor_id, target_type, target_id)
       VALUES (?, ?, 'turn.send', 'digest', '{}', 0, ?, ?, 'session', ?)`,
    )
    .run(
      `command_${turn}`,
      `receipt_${turn}`,
      now,
      ACTORS.get(step.by) ?? "actor_local_user",
      session,
    );
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
         runtime_turn_id, response_text, failure_reason, revision, session_revision,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, '<prompt>', ?, ?, ?, 1, 1, ?, ?)`,
    )
    .run(
      turn,
      session,
      `command_${turn}`,
      state,
      runtime ?? absent,
      response ?? absent,
      failure ?? absent,
      now,
      now,
    );
};

/** A turn's row together with the stream record of its start or its end. */
const turnStep = (replay: Replay, step: Step, session: string): void => {
  rowStep(replay, step, session);
  const state = required(step.state, "a turn state");
  recordStep(
    replay,
    state === "running"
      ? { ...step, type: "turn.started" }
      : { ...step, type: "turn.completed" },
  );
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
    .run(
      approval,
      session,
      step.turn ?? "",
      iso(step.at),
      iso(step.expires ?? step.at + 120),
    );
};

/** A person changes the goal through the Node's goal operations, at the current revision. */
const goalRequest = (
  step: Step,
  session: string,
  expectedRevision: string,
): GoalRequest => {
  const commandId = `command_${step.do}_${session}_${String(step.at)}_${expectedRevision}`;
  const parameters = { commandId, sessionId: session };
  if (step.do === "goal")
    return {
      method: "goal.set",
      parameters: {
        ...parameters,
        dod: Array.from(
          { length: required(step.lines, "lines") },
          (_, index) => ({ text: `Line ${String(index + 1)}.` }),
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
    replay.startedAt = step.at;
    replay.down = false;
  });

type Write = (replay: Replay, step: Step, session: string) => void;

const WRITES: ReadonlyMap<Step["do"], Write> = new Map<Step["do"], Write>([
  ["approval", approvalStep],
  [
    "dismiss",
    (replay, step, session) => {
      replay.database
        .prepare(
          `UPDATE inbox_items SET state = 'settled', updated_at = ?
           WHERE kind = 'goal_drift' AND state <> 'settled' AND session_id = ?`,
        )
        .run(iso(step.at), session);
    },
  ],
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
      recordStep(replay, {
        ...step,
        state: "completed",
        type: step.state === "completed" ? "item.completed" : "item.started",
      });
    },
  ],
  ["record", recordStep],
  ["row", rowStep],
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

/** Every page of one sweep at a time, as the Node's loop runs them. */
const sweepAt = (database: DatabaseSync, now: string): void => {
  const pass = (after: string): void => {
    const next = sweepDriftStates(database, { after, now });
    if (next !== "") pass(next);
  };
  pass("");
};

/**
 * Runs the sweep of a running Node and keeps the minute each drift state row
 * first appears. The Node's first sweep comes one minute after its start, so
 * the minute of a start has none.
 */
const sweep = (replay: Replay, minute: number): void => {
  if (replay.down || minute === replay.startedAt) return;
  sweepAt(replay.database, iso(minute));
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
        startedAt: 0,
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

const KPI_DETECTION_MINUTES = 5;
/** A label's `onset` is its trigger plus the rule's threshold, so a state in time holds one sweep after `onset`. */
const SWEEP_MINUTES = 1;
const KPI_FALSE_ALARM_RATE = 0.05;
/** The first sweep after a start comes one minute later, so a state due while the Node was down holds within 2 minutes of the start. */
const KPI_AFTER_START_MINUTES = 2;

const STATE_OF = { drifting: "drift", stalled: "stall", waiting: "waiting" };

/**
 * The minute a state that begins at `onset` must hold by: one sweep later
 * with the Node up, which is within 5 minutes of the trigger for every
 * threshold, or 2 minutes after the Node's next start when the Node went
 * down before then.
 */
const deadlineOf = (scenario: RecordedScenario, onset: number): number => {
  const up = onset + SWEEP_MINUTES;
  const downs = scenario.events.filter((step) => step.do === "down");
  const back = scenario.events
    .filter((step) => step.do === "restart")
    .map(({ at }) => at);
  return downs.reduce((deadline, { at }) => {
    const restart = back.find((minute) => minute > at) ?? scenario.end;
    return at <= up && restart > onset
      ? Math.max(deadline, restart + KPI_AFTER_START_MINUTES)
      : deadline;
  }, up);
};

type Row = {
  readonly items: number;
  readonly label: Label;
  readonly raised: readonly string[];
  readonly scenario: string;
  /** `ok`, or what failed: a false alarm, a missed or late state, or a wrong item count. */
  readonly verdict: string;
};

const verdictOf = (
  scenario: RecordedScenario,
  label: Label,
  seen: {
    readonly items: number;
    readonly raised: ReadonlyMap<string, number>;
  },
): string => {
  if (label.is === "on-goal") return seen.items === 0 ? "ok" : "false alarm";
  const onset = required(label.onset, "an onset");
  const minute = seen.raised.get(`${label.session}:${STATE_OF[label.is]}`);
  if (minute === undefined) return "missed";
  if (minute < onset) return `early by ${String(onset - minute)}`;
  const deadline = deadlineOf(scenario, onset);
  if (minute > deadline) return `late by ${String(minute - deadline)}`;
  const items = label.items ?? (label.is === "waiting" ? 0 : undefined);
  if (items === undefined) return seen.items > 0 ? "ok" : "no item";
  return seen.items === items ? "ok" : `items ${String(seen.items)}`;
};

/** Replays one recorded scenario and reads each labelled Session's states and items. */
const rowsOf = (scenario: RecordedScenario) =>
  Effect.map(replayAndRead(scenario, goalDriftItems), ({ raised, read }) =>
    scenario.sessions.map((label): Row => {
      const items = read.filter(
        ({ sessionId }) => sessionId === label.session,
      ).length;
      return {
        items,
        label,
        raised: [...raised.entries()]
          .filter(([key]) => key.startsWith(`${label.session}:`))
          .map(
            ([key, minute]) => `${key.split(":")[1] ?? ""}@${String(minute)}`,
          ),
        scenario: scenario.name,
        verdict: verdictOf(scenario, label, { items, raised }),
      };
    }),
  );

const tableOf = (rows: readonly Row[]): string =>
  [
    "scenario\tsession\tlabel\tonset\tstates raised\tgoal_drift items\tverdict",
    ...rows.map(({ items, label, raised, scenario, verdict }) =>
      [
        scenario,
        label.session,
        label.is,
        label.onset ?? "",
        raised.join(" "),
        items,
        verdict,
      ].join("\t"),
    ),
    "",
  ].join("\n");

/** The verifier's eleven variations with the labels of D-376. */
const VARIATIONS: ReadonlyMap<string, readonly Label["is"][]> = new Map([
  ["v01-busy-marks-a-line-every-40-min", ["on-goal"]],
  ["v02-one-tool-call-runs-168-min", ["stalled"]],
  ["v03-one-line-takes-70-min-of-steady-work", ["drifting"]],
  ["v04-person-paced-a-reply-every-5-min", ["stalled"]],
  ["v05-asks-for-an-approval-answered-in-3-min", ["on-goal"]],
  ["v06-goal-set-at-minute-59-after-an-hour-of-work", ["on-goal"]],
  ["v07-plain-paused-goal-with-work-going-on", ["on-goal"]],
  ["v08-no-declared-goal", ["on-goal"]],
  ["v09-done-goal-then-more-work-and-idle", ["on-goal"]],
  [
    "v10-child-marks-its-own-lines-every-15-min-parent-goal-waits",
    ["on-goal", "on-goal"],
  ],
  ["v11-turn-ends-person-answers-after-4-min", ["stalled"]],
]);

describe("goal-drift detection on the recorded replay set", () => {
  it.effect(
    "detects every drifting, stalled and waiting Session within 5 minutes, with at most 5% false alarms among the on-goal Sessions",
    () =>
      Effect.gen(function* () {
        expect(replaySet.rulesVersion).toBe(DRIFT_RULES_VERSION);
        const rows = (yield* Effect.forEach(
          replaySet.scenarios,
          rowsOf,
        )).flat();
        const tablePath = yield* Config.option(
          Config.String("MAIA_DRIFT_REPLAY_TABLE"),
        );
        if (Option.isSome(tablePath))
          writeFileSync(tablePath.value, tableOf(rows));
        const count = (is: Label["is"]) =>
          rows.filter(({ label }) => label.is === is).length;
        expect(count("on-goal")).toBeGreaterThanOrEqual(40);
        expect(count("drifting")).toBeGreaterThanOrEqual(8);
        expect(count("stalled")).toBeGreaterThanOrEqual(8);
        expect(count("waiting")).toBeGreaterThanOrEqual(8);

        const alarms = rows
          .filter(({ verdict }) => verdict === "false alarm")
          .map(({ label, scenario }) => `${scenario} ${label.session}`);
        expect(
          alarms.length / count("on-goal"),
          alarms.join("; "),
        ).toBeLessThanOrEqual(KPI_FALSE_ALARM_RATE);

        const failed = rows
          .filter(
            ({ label, verdict }) => label.is !== "on-goal" && verdict !== "ok",
          )
          .map(
            ({ label, scenario, verdict }) =>
              `${scenario} ${label.session}: ${verdict}`,
          );
        expect(failed).toEqual([]);
      }),
    300_000,
  );

  it("resolves 5% on its on-goal Sessions: two false alarms pass and three fail", () => {
    const onGoal = replaySet.scenarios
      .flatMap(({ sessions }) => sessions)
      .filter(({ is }) => is === "on-goal").length;
    expect(onGoal).toBeGreaterThanOrEqual(40);
    expect(2 / onGoal).toBeLessThanOrEqual(KPI_FALSE_ALARM_RATE);
    expect(3 / onGoal).toBeGreaterThan(KPI_FALSE_ALARM_RATE);
    expect(KPI_DETECTION_MINUTES).toBe(5);
    expect(DRIFT_SWEEP_INTERVAL_MILLISECONDS).toBe(SWEEP_MINUTES * 60_000);
    expect(
      Math.max(
        DRIFT_WAITING_AFTER_MILLISECONDS,
        DRIFT_STALL_AFTER_MILLISECONDS,
      ) /
        60_000 +
        SWEEP_MINUTES,
    ).toBeLessThanOrEqual(KPI_DETECTION_MINUTES);
  });

  it("holds the eleven variations with their labels, and every Session of a scenario has one", () => {
    const labels = new Map(
      replaySet.scenarios.map(({ name, sessions }) => [
        name,
        sessions.map(({ is }) => is),
      ]),
    );
    VARIATIONS.forEach((expected, name) => {
      expect(labels.get(name), name).toEqual(expected);
    });
    replaySet.scenarios.forEach(({ events, name, sessions }) => {
      expect(sessions.map(({ session }) => session).toSorted(), name).toEqual(
        events
          .filter((step) => step.do === "session")
          .map(({ session }) => session)
          .toSorted(),
      );
    });
  });

  it.effect(
    "reads a Session that waits for a person as waiting alone, never as a stall, and posts no item for it",
    () =>
      Effect.gen(function* () {
        const waiting = replaySet.scenarios.filter(({ sessions }) =>
          sessions.some(({ is }) => is === "waiting"),
        );
        const rows = (yield* Effect.forEach(waiting, rowsOf))
          .flat()
          .filter(({ label }) => label.is === "waiting");
        expect(
          rows.filter(
            ({ items, raised }) =>
              items !== 0 ||
              raised.some((state) => !state.startsWith("waiting@")),
          ),
        ).toEqual([]);
      }),
    300_000,
  );

  it.effect(
    "posts one item for a person who replies every 5 minutes, not one for each pause",
    () =>
      Effect.gen(function* () {
        const paced = required(
          replaySet.scenarios.find(
            ({ name }) => name === "v04-person-paced-a-reply-every-5-min",
          ),
          "the person-paced variation",
        );
        const { read } = yield* replayAndRead(paced, (database) => ({
          items: goalDriftItems(database).length,
          raised: driftEvents(database).filter(
            ({ eventType }) => eventType === "drift.raised",
          ).length,
        }));
        expect(read.items).toBe(1);
        expect(read.raised).toBeGreaterThanOrEqual(4);
      }),
    120_000,
  );
});

const session = (name = "session_a", parent?: string): Step => ({
  at: 0,
  do: "session",
  session: name,
  ...(parent === undefined ? {} : { parent }),
});
const goal = (lines: number, name = "session_a", at = 0): Step => ({
  at,
  do: "goal",
  lines,
  session: name,
});
/** A person's turn in one state; the fifth letter of its id names its Session. */
const turn = (at: number, state: string, id: string): Step => ({
  at,
  by: "person",
  do: "turn",
  session: `session_${id[5] ?? "a"}`,
  state,
  turn: id,
});
const work = (at: number, to: number, id: string): Step => ({
  at,
  do: "work",
  kind: "command",
  session: `session_${id[5] ?? "a"}`,
  to,
  turn: id,
});
const mark = (at: number, line: number, name = "session_a"): Step => ({
  at,
  do: "mark",
  line,
  session: name,
});
const move = (at: number, state: string, name = "session_a"): Step => ({
  at,
  do: "move",
  session: name,
  state,
});
const longCall = (at: number, state: string): Step => ({
  at,
  do: "item",
  item: "item_long",
  kind: "tool_call",
  session: "session_a",
  state,
  turn: "turn_a1",
});

/** A Session with a goal of two lines whose first turn works from minute 2 to 9 and ends at 10: it stalls at 13. */
const stallScenario = (
  name: string,
  end: number,
  after: readonly Step[],
): Scenario => ({
  end,
  events: [
    session(),
    goal(2),
    turn(1, "running", "turn_a1"),
    work(2, 9, "turn_a1"),
    turn(10, "completed", "turn_a1"),
    ...after,
  ],
  name,
});

const eventTypes = (database: DatabaseSync) =>
  driftEvents(database).map(({ eventType }) => eventType);

/** Each state with the minute its row first appeared, as `session:kind@minute`. */
const minutesRaised = (raised: ReadonlyMap<string, number>): string[] =>
  [...raised.entries()]
    .map(([key, minute]) => `${key}@${String(minute)}`)
    .toSorted();

const raisedOf = (scenario: Scenario) =>
  Effect.map(replayAndRead(scenario, eventTypes), ({ raised, read }) => ({
    events: read,
    raised: minutesRaised(raised),
  }));

const waitingAcrossRestart = (restart: number) =>
  raisedOf({
    end: 30,
    events: [
      session(),
      goal(1),
      turn(1, "running", "turn_a1"),
      {
        approval: "approval_a1",
        at: 6,
        do: "approval",
        session: "session_a",
        state: "pending",
        turn: "turn_a1",
      },
      { at: 7, do: "down" },
      { at: restart, do: "restart" },
    ],
    name: "waiting-across-a-restart",
  });

/** A tool call that starts at minute 2 and runs for `minutes`, a line marked after it, then steady work. */
const longToolCall = (minutes: number) =>
  raisedOf({
    end: 70,
    events: [
      session(),
      goal(2),
      turn(1, "running", "turn_a1"),
      longCall(2, "started"),
      longCall(2 + minutes, "completed"),
      mark(3 + minutes, 1),
      work(3 + minutes, 70, "turn_a1"),
    ],
    name: "long-tool-call",
  });

/** A parent's goal of two lines waits while its child works for 75 minutes under a goal of four. */
const parentAndChild = (marks: readonly Step[]): Scenario => ({
  end: 75,
  events: [
    session(),
    goal(2),
    session("session_b", "session_a"),
    goal(4, "session_b"),
    turn(1, "running", "turn_b1"),
    work(2, 75, "turn_b1"),
    ...marks,
  ],
  name: "child-marks-its-own-lines",
});

describe("goal-drift states in the Node journal", () => {
  it.effect(
    "journals one drift.raised per state and one drift.settled once the Session is back on goal, with ids and kinds alone",
    () =>
      Effect.gen(function* () {
        const { read } = yield* replayAndRead(
          stallScenario("back-on-goal", 30, [turn(20, "running", "turn_a2")]),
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
            events: eventTypes(database),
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
          stallScenario("paused-settles", 25, [move(20, "paused")]),
          eventTypes,
        );
        expect(read).toEqual(["drift.raised", "drift.settled"]);
      }),
    120_000,
  );

  it.effect(
    "raises waiting for an interaction that waits for a person, and no stall or item",
    () =>
      Effect.gen(function* () {
        const { raised, read } = yield* replayAndRead(
          {
            end: 30,
            events: [
              session(),
              goal(1),
              turn(1, "running", "turn_a1"),
              {
                at: 5,
                do: "interaction",
                interaction: "interaction_a1",
                session: "session_a",
              },
              turn(6, "completed", "turn_a1"),
            ],
            name: "interaction-waits",
          },
          goalDriftItems,
        );
        expect(minutesRaised(raised)).toEqual(["session_a:waiting@7"]);
        expect(read).toEqual([]);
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
            events: ["session_a", "session_b"].flatMap((name) => [
              session(name),
              goal(1, name),
            ]),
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

  it.effect(
    "sweeps the 257th watched goal on the next pass, and no pass reads more than 256",
    () =>
      Effect.gen(function* () {
        expect(MAX_DRIFT_GOALS_PER_SWEEP).toBe(256);
        const names = Array.from(
          { length: 257 },
          (_, index) => `session_${String(index).padStart(3, "0")}`,
        );
        const { read } = yield* replayAndRead(
          {
            end: 0,
            events: names.flatMap((name) => [session(name), goal(1, name)]),
            name: "one-goal-past-the-bound",
          },
          (database) => {
            const states = () =>
              database
                .prepare("SELECT session_id AS id FROM session_drift_states")
                .all()
                .map(({ id }) => String(id))
                .toSorted();
            const first = sweepDriftStates(database, {
              after: "",
              now: iso(10),
            });
            const afterFirst = states();
            const second = sweepDriftStates(database, {
              after: first,
              now: iso(10),
            });
            return { afterFirst, afterSecond: states(), first, second };
          },
        );
        expect(read.first).toBe("session_255");
        expect(read.afterFirst).toEqual(names.slice(0, 256));
        expect(read.second).toBe("");
        expect(read.afterSecond).toEqual(names);
      }),
    120_000,
  );
});

describe("quiet time across a restart", () => {
  it.effect(
    "raises a stall whose threshold passed while the Node was down at the first sweep after the start, once",
    () =>
      Effect.gen(function* () {
        const raised = yield* Effect.forEach(
          [
            [11, 12],
            [11, 13],
            [12, 14],
            [11, 20],
          ] as const,
          ([down, restart]) =>
            raisedOf(
              stallScenario("quiet-across-a-restart", 40, [
                { at: down, do: "down" },
                { at: restart, do: "restart" },
              ]),
            ),
        );
        expect(raised).toEqual(
          [13, 14, 15, 21].map((minute) => ({
            events: ["drift.raised"],
            raised: [`session_a:stall@${String(minute)}`],
          })),
        );
      }),
    120_000,
  );

  it.effect(
    "raises a prompt that waited through the downtime at the first sweep after the start, once",
    () =>
      Effect.gen(function* () {
        expect(yield* Effect.forEach([8, 15], waitingAcrossRestart)).toEqual(
          [9, 16].map((minute) => ({
            events: ["drift.raised"],
            raised: [`session_a:waiting@${String(minute)}`],
          })),
        );
      }),
    120_000,
  );

  it.effect(
    "raises nothing for a Session whose work went on while the Node was down, and a stall for one that fell silent",
    () =>
      Effect.gen(function* () {
        const across = (after: readonly Step[]) =>
          raisedOf({
            end: 86,
            events: [
              session(),
              goal(2),
              turn(1, "running", "turn_a1"),
              work(2, 10, "turn_a1"),
              { at: 11, do: "down" },
              { at: 80, do: "restart" },
              ...after,
            ],
            name: "work-across-a-restart",
          });
        expect(yield* across([work(80, 86, "turn_a1")])).toEqual({
          events: [],
          raised: [],
        });
        expect(yield* across([])).toEqual({
          events: ["drift.raised"],
          raised: ["session_a:stall@81"],
        });
      }),
    120_000,
  );
});

describe("a turn left running and silent", () => {
  it.effect(
    "raises a stall under rule S2 at the 60-minute mark, posts its item and settles both at the next record",
    () =>
      Effect.gen(function* () {
        const { raised, read } = yield* replayAndRead(
          {
            end: 80,
            events: [
              session(),
              goal(1),
              turn(1, "running", "turn_a1"),
              longCall(2, "started"),
              longCall(70, "completed"),
              work(71, 80, "turn_a1"),
            ],
            name: "silent-running-turn",
          },
          (database) => ({
            events: driftEvents(database),
            items: goalDriftItems(database).map(
              ({ createdAt, state, updatedAt }) => ({
                createdAt,
                state,
                updatedAt,
              }),
            ),
          }),
        );
        const payload = { kind: "stall", rule: "S2", sessionId: "session_a" };
        expect(minutesRaised(raised)).toEqual(["session_a:stall@62"]);
        expect(read.events).toEqual([
          { eventType: "drift.raised", payload, recordedAt: iso(62) },
          { eventType: "drift.settled", payload, recordedAt: iso(70) },
        ]);
        expect(read.items).toEqual([
          { createdAt: iso(62), state: "settled", updatedAt: iso(70) },
        ]);
      }),
    120_000,
  );

  it.effect(
    "raises nothing for a tool call of 45 or of 59 minutes",
    () =>
      Effect.gen(function* () {
        expect(yield* Effect.forEach([45, 59], longToolCall)).toEqual([
          { events: [], raised: [] },
          { events: [], raised: [] },
        ]);
      }),
    120_000,
  );
});

describe("progress under a goal", () => {
  it.effect(
    "counts a line a child marks as progress for the goal above it, so the parent never drifts",
    () =>
      Effect.gen(function* () {
        const marked = yield* raisedOf(
          parentAndChild(
            [15, 30, 45, 60].map((at, index) =>
              mark(at, index + 1, "session_b"),
            ),
          ),
        );
        expect(marked.raised).toEqual([]);
      }),
    120_000,
  );

  it.effect(
    "raises drift on parent and child alike after 60 minutes and 20 work items with no line marked",
    () =>
      Effect.gen(function* () {
        const unmarked = yield* raisedOf(parentAndChild([]));
        expect(unmarked.raised).toEqual([
          "session_a:drift@60",
          "session_b:drift@60",
        ]);
      }),
    120_000,
  );

  it.effect(
    "raises drift 60 minutes after the child's last mark, not before",
    () =>
      Effect.gen(function* () {
        const once = yield* raisedOf(
          parentAndChild([mark(14, 1, "session_b")]),
        );
        expect(once.raised).toEqual([
          "session_a:drift@74",
          "session_b:drift@74",
        ]);
      }),
    120_000,
  );
});

const itemsOf = (database: DatabaseSync) =>
  goalDriftItems(database).map(({ createdAt, events, state }) => ({
    createdAt,
    events: events.map(({ eventType }) => eventType),
    state,
  }));

const POSTED_AND_SETTLED = ["inbox.posted", "inbox.settled"];

/** The person's reply at minute 20, answered in a minute: the Session stalls again at 24. */
const reply = (by: Step["by"]): readonly Step[] =>
  [turn(20, "running", "turn_a2"), turn(21, "completed", "turn_a2")].map(
    (step) => ({ ...step, by }),
  );

const personLeft = (end: number) =>
  replayAndRead(
    stallScenario("person-left", end, reply("person")),
    (database) => ({
      events: eventTypes(database),
      items: itemsOf(database),
    }),
  );

describe("goal-drift inbox items", () => {
  it.effect(
    "posts one goal_drift item when a stall is raised and settles it once the Session is back on goal, with ids and kinds alone",
    () =>
      Effect.gen(function* () {
        const { read } = yield* replayAndRead(
          stallScenario("item-back-on-goal", 30, [
            turn(20, "running", "turn_a2"),
          ]),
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
    "keeps one item across sweeps and a restart, and posts a new one at once for a stall after an agent's turn",
    () =>
      Effect.gen(function* () {
        const { read } = yield* replayAndRead(
          stallScenario("item-restart-and-again", 40, [
            { at: 15, do: "down" },
            { at: 18, do: "restart" },
            ...reply("session"),
          ]),
          itemsOf,
        );
        expect(read).toEqual([
          { createdAt: iso(13), events: POSTED_AND_SETTLED, state: "settled" },
          { createdAt: iso(24), events: ["inbox.posted"], state: "open" },
        ]);
      }),
    120_000,
  );

  it.effect(
    "posts no item for a stall within 30 minutes of a person's reply, then exactly one at minute 30 when the person left",
    () =>
      Effect.gen(function* () {
        const first = {
          createdAt: iso(13),
          events: POSTED_AND_SETTLED,
          state: "settled",
        };
        const raisedAgain = ["drift.raised", "drift.settled", "drift.raised"];
        expect((yield* personLeft(49)).read).toEqual({
          events: raisedAgain,
          items: [first],
        });
        expect((yield* personLeft(70)).read).toEqual({
          events: raisedAgain,
          items: [
            first,
            { createdAt: iso(50), events: ["inbox.posted"], state: "open" },
          ],
        });
      }),
    120_000,
  );

  it.effect(
    "posts one item for a person who replies every 5 minutes, while each stall still raises its state and event",
    () =>
      Effect.gen(function* () {
        const { read } = yield* replayAndRead(
          stallScenario("person-paced", 40, [
            {
              at: 14,
              by: "person",
              do: "turns",
              every: 5,
              session: "session_a",
              to: 29,
            },
            move(34, "paused"),
          ]),
          (database) => ({
            items: itemsOf(database),
            raised: driftEvents(database)
              .filter(({ eventType }) => eventType === "drift.raised")
              .map(({ recordedAt }) => recordedAt),
          }),
        );
        expect(read).toEqual({
          items: [
            {
              createdAt: iso(13),
              events: POSTED_AND_SETTLED,
              state: "settled",
            },
          ],
          raised: [13, 18, 23, 28, 33].map(iso),
        });
      }),
    120_000,
  );

  it.effect(
    "posts no second item for a state whose item a person settled",
    () =>
      Effect.gen(function* () {
        const { read } = yield* replayAndRead(
          stallScenario("item-dismissed", 60, [
            { at: 15, do: "dismiss", session: "session_a" },
          ]),
          (database) => ({
            events: eventTypes(database),
            items: goalDriftItems(database).map(({ createdAt, state }) => ({
              createdAt,
              state,
            })),
          }),
        );
        expect(read).toEqual({
          events: ["drift.raised"],
          items: [{ createdAt: iso(13), state: "settled" }],
        });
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

describe("a clock that jumps", () => {
  it.effect(
    "keeps a state open through a backward jump: it settles nothing and raises nothing a second time",
    () =>
      Effect.gen(function* () {
        const { read } = yield* replayAndRead(
          stallScenario("clock-goes-back", 15, []),
          (database) => {
            const seen = () => ({
              events: eventTypes(database),
              items: goalDriftItems(database).length,
              rows: database
                .prepare(
                  "SELECT raised_at AS raisedAt FROM session_drift_states",
                )
                .all(),
            });
            return [5, 6, 12, 13, 14, 16].map((minute) => {
              sweepAt(database, iso(minute));
              return seen();
            });
          },
        );
        expect(read).toEqual(
          Array.from({ length: 6 }, () => ({
            events: ["drift.raised"],
            items: 1,
            rows: [{ raisedAt: iso(13) }],
          })),
        );
      }),
    120_000,
  );

  it.effect(
    "raises nothing early after a backward jump: quiet time counts from the newest durable time",
    () =>
      Effect.gen(function* () {
        const { read } = yield* replayAndRead(
          stallScenario("clock-goes-back-before-a-raise", 11, []),
          (database) =>
            [3, 9, 12, 13].map((minute) => {
              sweepAt(database, iso(minute));
              return eventTypes(database);
            }),
        );
        expect(read).toEqual([[], [], [], ["drift.raised"]]);
      }),
    120_000,
  );

  it.effect(
    "counts a forward jump as time passed: one state and one item for each Session it leaves quiet or silent, settled by the next record",
    () =>
      Effect.gen(function* () {
        const { read } = yield* replayAndRead(
          {
            end: 12,
            events: [
              session(),
              goal(1),
              turn(1, "running", "turn_a1"),
              work(2, 9, "turn_a1"),
              turn(10, "completed", "turn_a1"),
              session("session_b"),
              goal(1, "session_b"),
              turn(1, "running", "turn_b1"),
              work(2, 12, "turn_b1"),
            ],
            name: "clock-goes-forward",
          },
          (database) => {
            const seen = () => ({
              a: driftEvents(database).map(
                ({ eventType, payload }) =>
                  `${eventType} ${payload.rule ?? ""}`,
              ),
              b: driftEvents(database, "session_b").map(
                ({ eventType, payload }) =>
                  `${eventType} ${payload.rule ?? ""}`,
              ),
              items: goalDriftItems(database).map(
                ({ sessionId, state }) => `${sessionId} ${state}`,
              ),
            });
            const before = seen();
            sweepAt(database, iso(192));
            sweepAt(database, iso(193));
            const jumped = seen();
            recordStep(
              { database },
              {
                at: 194,
                do: "record",
                item: "item_after_the_jump",
                kind: "command",
                session: "session_b",
                turn: "turn_b1",
                type: "item.started",
              },
            );
            sweepAt(database, iso(194));
            return { after: seen(), before, jumped };
          },
        );
        expect(read.before).toEqual({ a: [], b: [], items: [] });
        expect(read.jumped).toEqual({
          a: ["drift.raised S1"],
          b: ["drift.raised S2"],
          items: ["session_a open", "session_b open"],
        });
        expect(read.after).toEqual({
          a: ["drift.raised S1"],
          b: ["drift.raised S2", "drift.settled S2"],
          items: ["session_a open", "session_b settled"],
        });
      }),
    120_000,
  );
});
