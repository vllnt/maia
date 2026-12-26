import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { RoutineSchedule, RoutineTemplate } from "@maiaos/protocol";
import { Clock, Duration, Effect, Fiber, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { appendEvent } from "../../events/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestProject,
  sessionTestRecordedAt,
} from "../../testing/database/index.js";
import {
  disableTestAgent,
  seedTestAgent,
  seedTestAgentSession,
} from "../../testing/seeds/index.js";
import {
  type FinishedFireSession,
  makeRoutineDatabaseOperations,
  type RoutineDatabaseOperations,
  type RoutineRequest,
} from "../index.js";

import { makeRoutineLauncher } from "./launcher.js";
import {
  makeRoutineScheduler,
  type RoutineLaunch,
  RoutineLaunchFailure,
} from "./scheduler.js";

const START = "2026-10-03T10:00:00.000Z";
const actorId = "actor_local_user";

type FireRow = {
  readonly outcome: string;
  readonly reason: string;
  readonly scheduledAt: string;
  readonly sessionId: string;
};

const insertSession = (database: DatabaseSync, sessionId: string): void => {
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
    )
    .run(sessionId, sessionTestRecordedAt, sessionTestRecordedAt);
  database.exec("PRAGMA foreign_keys = ON");
};

const insertTurn = (
  database: DatabaseSync,
  input: {
    readonly commandId?: string;
    readonly sessionId: string;
    readonly state: "completed" | "running";
    readonly turnId: string;
  },
): void => {
  const { sessionId, state, turnId } = input;
  const { commandId = `command_${turnId}` } = input;
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
         runtime_turn_id, response_text, revision, session_revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'Go.', 'runtime_turn', NULLIF(?, ''), 1, 1, ?, ?)`,
    )
    .run(
      turnId,
      sessionId,
      commandId,
      state,
      state === "completed" ? "Done." : "",
      sessionTestRecordedAt,
      sessionTestRecordedAt,
    );
  database.exec("PRAGMA foreign_keys = ON");
};

/** A Session and its first turn, inserted the way a launch leaves them. */
const insertLaunched = (
  database: DatabaseSync,
  index: number,
  state: "completed" | "running",
): { readonly sessionId: string; readonly turnId: string } => {
  const sessionId = `session_fire_${String(index)}`;
  const turnId = `turn_fire_${String(index)}`;
  insertSession(database, sessionId);
  insertTurn(database, { sessionId, state, turnId });
  return { sessionId, turnId };
};

const completeAllTurns = (database: DatabaseSync): void => {
  database.exec(
    "UPDATE session_turns SET state = 'completed', response_text = 'Done.'",
  );
};

const crashedFireId = `fire_${"c".repeat(32)}`;
const schedulerActor = (routineId: string): string =>
  `actor_node-automation_routine-scheduler_${routineId}`;

/** A fire a crash left launching, attached to `sessionId` when the launch got that far. */
const leaveLaunching = (database: DatabaseSync, sessionId = ""): void => {
  database
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, scheduled_at, session_id,
         outcome, recorded_at, updated_at)
       SELECT ?, routine_id, ?, NULLIF(?, ''), 'launching', ?, ?
       FROM routines`,
    )
    .run(crashedFireId, START, sessionId, START, START);
};

/** The first turn of the crashed fire's command id, sent to `sessionId` with the receipt `actorId` and `method` recorded. */
const sendCrashedFireTurn = (
  database: DatabaseSync,
  input: {
    readonly actorId: string;
    readonly method?: string;
    readonly sessionId: string;
  },
): void => {
  const { actorId, method = "turn.send", sessionId } = input;
  const commandId = `${crashedFireId}.send`;
  insertTurn(database, {
    commandId,
    sessionId,
    state: "running",
    turnId: `turn_${sessionId}`,
  });
  database
    .prepare(
      `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest,
         result_json, event_cursor, created_at, actor_id, target_type, target_id)
       VALUES (?, ?, ?, 'sha256:test', '{}', 1, ?, ?, 'session', ?)`,
    )
    .run(
      commandId,
      `receipt_${sessionId}`,
      method,
      sessionTestRecordedAt,
      actorId,
      sessionId,
    );
};

const fires = (database: DatabaseSync): readonly FireRow[] =>
  database
    .prepare(
      `SELECT outcome, COALESCE(reason, '') AS reason, scheduled_at AS scheduledAt,
         COALESCE(session_id, '') AS sessionId
       FROM routine_fires ORDER BY sequence`,
    )
    .all() as unknown as readonly FireRow[];

/** Steps the test clock one second at a time so each retry registers its next sleep. */
const advanceSeconds = (seconds: number) =>
  Effect.forEach(
    Array.from({ length: seconds }),
    () => TestClock.adjust("1 second"),
    { discard: true },
  );

/** The launch attempts made in each of the next `ticks` 5-second windows, which hold one tick apiece. */
const attemptsPerTick = (
  launches: { readonly count: () => number },
  ticks: number,
) =>
  Effect.forEach(Array.from({ length: ticks }), () =>
    Effect.gen(function* () {
      const before = launches.count();
      yield* advanceSeconds(5);
      return launches.count() - before;
    }),
  );

const settledAt = (database: DatabaseSync): readonly string[] =>
  database
    .prepare(
      "SELECT updated_at AS updatedAt FROM routine_fires ORDER BY sequence",
    )
    .all()
    .map((row) => String(row.updatedAt));

const DEFAULT_TEMPLATE: Record<string, string> = { executor: "claude-code" };

const send = (operations: RoutineDatabaseOperations, value: RoutineRequest) =>
  operations.executeRoutineRequest(actorId, value);

const QUARTER_HOUR: RoutineSchedule = {
  expression: "*/15 * * * *",
  timezone: "UTC",
};

type RoutineBody = {
  readonly commandId: string;
  readonly name: string;
  readonly schedule: RoutineSchedule;
  readonly template: RoutineTemplate;
};

const routineBody = (
  schedule: RoutineSchedule,
  template: Record<string, string>,
  commandId: string,
): RoutineBody => ({
  commandId,
  name: "Quarter hour",
  schedule,
  template: { projectId: "project_01", prompt: "Go.", ...template },
});

/** Creates a routine through its preview and confirmation, as a person does. */
const createFrom = (operations: RoutineDatabaseOperations, body: RoutineBody) =>
  Effect.gen(function* () {
    const previewed = yield* send(operations, {
      method: "routine.create.preview",
      parameters: body,
    });
    if (previewed.method !== "routine.create.preview")
      return yield* Effect.die("preview");
    const created = yield* send(operations, {
      method: "routine.create.confirm",
      parameters: {
        ...body,
        inputDigest: previewed.inputDigest,
        proof: previewed.proof,
      },
    });
    if (created.method !== "routine.create.confirm")
      return yield* Effect.die("confirm");
    return created.routine;
  });

const createRoutine = (
  operations: RoutineDatabaseOperations,
  template: Record<string, string> = DEFAULT_TEMPLATE,
  commandId = "command_routine_create",
) => createFrom(operations, routineBody(QUARTER_HOUR, template, commandId));

/** Disables through its preview and confirmation, as a person does. */
const disableRoutine = (
  operations: RoutineDatabaseOperations,
  routine: { readonly id: string; readonly revision: string },
) =>
  Effect.gen(function* () {
    const body = {
      commandId: "command_routine_disable",
      expectedRevision: routine.revision,
      routineId: routine.id,
    };
    const previewed = yield* send(operations, {
      method: "routine.disable.preview",
      parameters: body,
    });
    if (previewed.method !== "routine.disable.preview")
      return yield* Effect.die("preview");
    yield* send(operations, {
      method: "routine.disable.confirm",
      parameters: {
        ...body,
        inputDigest: previewed.inputDigest,
        proof: previewed.proof,
      },
    });
  });

type Launches = {
  readonly count: () => number;
  readonly launch: RoutineLaunch;
};

/** A launcher that records each fire and leaves the given turn state behind. */
const recordingLauncher = (
  database: DatabaseSync,
  turnState: "completed" | "running",
): Launches => {
  let launched = 0;
  return {
    count: () => launched,
    launch: () =>
      Effect.sync(() => insertLaunched(database, ++launched, turnState)),
  };
};

/**
 * A launcher that creates a Session for the fire, then fails the launch. A
 * repeat for the same fire reuses its Session, as the Node's replayed create
 * does.
 */
const failingLauncher =
  (reason: "launch_failed" | "saturated") =>
  (database: DatabaseSync, operations: RoutineDatabaseOperations): Launches => {
    let attempts = 0;
    const sessions = new Map<string, string>();
    return {
      count: () => attempts,
      launch: (fire) =>
        Effect.gen(function* () {
          attempts += 1;
          const sessionId =
            sessions.get(fire.fireId) ??
            `session_fire_${String(sessions.size + 1)}`;
          if (!sessions.has(fire.fireId)) insertSession(database, sessionId);
          sessions.set(fire.fireId, sessionId);
          yield* operations
            .attachRoutineFireSession({ fireId: fire.fireId, sessionId })
            .pipe(Effect.orDie);
          return yield* Effect.fail(new RoutineLaunchFailure({ reason }));
        }),
    };
  };

/**
 * A Node whose capacity the test frees: until then every launch fails as
 * saturated, after `seconds` of Clock time when the test sets them.
 */
type Capacity = { free: boolean; seconds?: number };

const gatedLauncher =
  (capacity: Capacity) =>
  (database: DatabaseSync): Launches => {
    let launched = 0;
    let attempts = 0;
    return {
      count: () => attempts,
      launch: () => {
        attempts += 1;
        if (capacity.free)
          return Effect.sync(() =>
            insertLaunched(database, ++launched, "completed"),
          );
        const refused = Effect.fail(
          new RoutineLaunchFailure({ reason: "saturated" }),
        );
        return capacity.seconds === undefined
          ? refused
          : Effect.sleep(Duration.seconds(capacity.seconds)).pipe(
              Effect.andThen(refused),
            );
      },
    };
  };

/** The store whose claim takes `delay.seconds` of Clock time, as a writer busy with another write does. */
const slowClaim =
  (delay: { seconds: number }) =>
  (operations: RoutineDatabaseOperations): RoutineDatabaseOperations => ({
    ...operations,
    claimDueRoutineFires: (limit) =>
      delay.seconds === 0
        ? operations.claimDueRoutineFires(limit)
        : Effect.sleep(Duration.seconds(delay.seconds)).pipe(
            Effect.andThen(() => operations.claimDueRoutineFires(limit)),
          ),
  });

/** Creates routines until `total` exist, spread evenly across `projects` Projects; `setup` made the first, in Project 1. */
const createFleet = (
  database: DatabaseSync,
  operations: RoutineDatabaseOperations,
  shape: { readonly projects: number; readonly total: number },
) =>
  Effect.forEach(
    Array.from({ length: shape.total - 1 }),
    (_, index) => {
      const projectId = `project_0${String(((index + 1) % shape.projects) + 1)}`;
      seedSessionTestProject(database, projectId);
      return createRoutine(
        operations,
        { ...DEFAULT_TEMPLATE, projectId },
        `command_fleet_${String(index)}`,
      );
    },
    { discard: true },
  );

/** The store with a settlement write that fails `failures` times with `code`, then lands. */
const flakySettle =
  (failures: number, code: "storage_conflict" | "storage_failed") =>
  (operations: RoutineDatabaseOperations): RoutineDatabaseOperations => {
    let remaining = failures;
    return {
      ...operations,
      settleRoutineFire: (fireId, settlement) =>
        remaining-- > 0
          ? Effect.fail(makeNodeRuntimeError(code, "The store is down.", true))
          : operations.settleRoutineFire(fireId, settlement),
    };
  };

const EVENT_SCHEDULE: RoutineSchedule = { event: "session.status.changed" };
let statusSequence = 0n;

/** Appends a Session status event to the journal now, on `sessionId`'s subject, and returns its ID. */
const appendStatusEvent = (database: DatabaseSync, sessionId: string) =>
  Effect.gen(function* () {
    const milliseconds = yield* Clock.currentTimeMillis;
    return appendEvent(database, {
      aggregateId: sessionId,
      aggregateSequence: ++statusSequence,
      aggregateType: "session-status",
      kind: "session.status.changed",
      payloadJson: '{"from":null,"to":"idle"}',
      recordedAt: new Date(milliseconds).toISOString(),
      version: 1,
    }).id;
  });

type EventFireRow = {
  readonly eventId: string;
  readonly missed: number;
  readonly outcome: string;
};

const eventFires = (database: DatabaseSync): readonly EventFireRow[] =>
  database
    .prepare(
      `SELECT event_id AS eventId, COALESCE(missed, 0) AS missed, outcome
       FROM routine_fires WHERE trigger_kind = 'event' ORDER BY sequence`,
    )
    .all()
    .map((row) => ({
      eventId: String(row.eventId),
      missed: Number(row.missed),
      outcome: String(row.outcome),
    }));

type StopMode = "die" | "record";

type SetupConfig = {
  /** Runs once the journal exists, ahead of the routine's creation, as history does. */
  readonly before: (database: DatabaseSync) => Effect.Effect<void>;
  readonly launcher: (
    database: DatabaseSync,
    operations: RoutineDatabaseOperations,
  ) => Launches;
  readonly schedule: RoutineSchedule;
  /** The Clock time the Node starts at; the default is `START`. */
  readonly start?: string;
  readonly stopMode: StopMode;
  readonly storeOf: (
    operations: RoutineDatabaseOperations,
  ) => RoutineDatabaseOperations;
};

const setupWith = ({
  before,
  launcher,
  schedule,
  start = START,
  stopMode,
  storeOf,
}: SetupConfig) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(start));
    const database = makeSessionTestDatabase();
    yield* before(database);
    const operations = makeRoutineDatabaseOperations(
      database,
      yield* Semaphore.make(1),
    );
    const launches = launcher(database, operations);
    const stopped: string[] = [];
    const targets: FinishedFireSession[] = [];
    const scheduler = yield* makeRoutineScheduler({
      launch: launches.launch,
      stop: (target) =>
        stopMode === "die"
          ? Effect.die("The stop crashed.")
          : Effect.sync(() => {
              stopped.push(target.sessionId);
              targets.push(target);
              database
                .prepare(
                  "UPDATE sessions SET state = 'stopped' WHERE session_id = ?",
                )
                .run(target.sessionId);
            }),
      store: storeOf(operations),
    });
    const routine = yield* createFrom(
      operations,
      routineBody(schedule, DEFAULT_TEMPLATE, "command_routine_create"),
    );
    const loop = yield* Effect.forkChild(scheduler.run);
    return {
      database,
      launches,
      loop,
      operations,
      routine,
      scheduler,
      stopped,
      targets,
    };
  });

/** A Node with a quarter-hour cron routine running. */
const setup = (
  launcher: SetupConfig["launcher"],
  stopMode: StopMode = "record",
  storeOf: SetupConfig["storeOf"] = (operations) => operations,
) =>
  setupWith({
    before: () => Effect.void,
    launcher,
    schedule: QUARTER_HOUR,
    stopMode,
    storeOf,
  });

/** A Node with a routine that fires on each Session status event running. */
const setupEvents = (
  launcher: SetupConfig["launcher"],
  before: SetupConfig["before"] = () => Effect.void,
) =>
  setupWith({
    before,
    launcher,
    schedule: EVENT_SCHEDULE,
    stopMode: "record",
    storeOf: (operations) => operations,
  });

/** A Node with a routine on `schedule` running, from `start`. */
const setupSchedule = (
  schedule: RoutineSchedule,
  launcher: SetupConfig["launcher"],
  start?: string,
) =>
  setupWith({
    before: () => Effect.void,
    launcher,
    schedule,
    ...(start === undefined ? {} : { start }),
    stopMode: "record",
    storeOf: (operations) => operations,
  });

/** The routine's next slot, as a person lists it. */
const nextSlotOf = (operations: RoutineDatabaseOperations) =>
  Effect.map(
    operations.executeRoutineRequest(actorId, {
      method: "routine.list",
      parameters: { limit: 10 },
    }),
    (listed) =>
      listed.method === "routine.list"
        ? {
            nextFireAt: listed.items[0]?.nextFireAt,
            state: listed.items[0]?.state,
          }
        : {},
  );

/** What each fire folded in, oldest first; an empty column reads as zero. */
const foldedSlots = (database: DatabaseSync): readonly number[] =>
  database
    .prepare(
      "SELECT COALESCE(missed, 0) AS missed FROM routine_fires ORDER BY sequence",
    )
    .all()
    .map((row) => Number(row.missed));

describe("routine scheduler", () => {
  it.effect(
    "E1: a cron routine created through preview and confirm fires at its slot and starts an agent Session within the minute",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, launches, loop, routine, scheduler } = yield* setup(
            (db) => recordingLauncher(db, "completed"),
          );
          expect(routine.schedule).toEqual(QUARTER_HOUR);
          yield* TestClock.adjust("14 minutes");
          yield* TestClock.adjust("59 seconds");
          yield* scheduler.idle;
          expect(launches.count()).toBe(0);
          expect(fires(database)).toEqual([]);
          yield* TestClock.adjust("1 minute");
          yield* scheduler.idle;
          expect(launches.count()).toBe(1);
          expect(fires(database)).toEqual([
            {
              outcome: "started",
              reason: "",
              scheduledAt: "2026-10-03T10:15:00.000Z",
              sessionId: "session_fire_1",
            },
          ]);
          const recorded = database
            .prepare("SELECT recorded_at AS recordedAt FROM routine_fires")
            .get();
          expect(
            Date.parse(String(recorded?.recordedAt)) -
              Date.parse("2026-10-03T10:15:00.000Z"),
          ).toBeLessThan(60_000);
          yield* Fiber.interrupt(loop);
        }),
      ),
  );

  it.effect(
    "E2: an event routine fires once per new event batch, never on earlier events or on its own Sessions",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, launches, loop, scheduler } = yield* setupEvents(
            (db) => recordingLauncher(db, "completed"),
            (db) =>
              appendStatusEvent(db, "session_earlier").pipe(Effect.asVoid),
          );
          const pass = TestClock.adjust("10 seconds").pipe(
            Effect.andThen(scheduler.idle),
          );
          yield* TestClock.adjust("1 minute");
          yield* scheduler.idle;
          expect(launches.count()).toBe(0);
          expect(eventFires(database)).toEqual([]);
          const first = yield* appendStatusEvent(database, "session_a");
          yield* pass;
          expect(launches.count()).toBe(1);
          expect(eventFires(database)).toEqual([
            { eventId: first, missed: 0, outcome: "started" },
          ]);
          yield* TestClock.adjust("1 minute");
          yield* scheduler.idle;
          expect(launches.count()).toBe(1);
          yield* appendStatusEvent(database, "session_fire_1");
          yield* pass;
          expect(launches.count()).toBe(1);
          const second = yield* appendStatusEvent(database, "session_b");
          yield* pass;
          expect(launches.count()).toBe(2);
          yield* appendStatusEvent(database, "session_c");
          yield* appendStatusEvent(database, "session_d");
          const newest = yield* appendStatusEvent(database, "session_e");
          yield* pass;
          expect(launches.count()).toBe(3);
          expect(eventFires(database)).toEqual([
            { eventId: first, missed: 0, outcome: "started" },
            { eventId: second, missed: 0, outcome: "started" },
            { eventId: newest, missed: 2, outcome: "started" },
          ]);
          yield* Fiber.interrupt(loop);
        }),
      ),
  );

  it.effect(
    "E4: a paused cron routine fires nothing, and a resumed one fires again from its next slot",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, launches, loop, operations, routine, scheduler } =
            yield* setup((db) => recordingLauncher(db, "completed"));
          yield* TestClock.adjust("16 minutes");
          yield* scheduler.idle;
          expect(launches.count()).toBe(1);
          const paused = yield* send(operations, {
            method: "routine.pause",
            parameters: {
              commandId: "command_routine_pause",
              expectedRevision: routine.revision,
              routineId: routine.id,
            },
          });
          if (paused.method !== "routine.pause")
            return yield* Effect.die("pause");
          yield* TestClock.adjust("1 hour");
          yield* scheduler.idle;
          expect(launches.count()).toBe(1);
          expect(fires(database)).toHaveLength(1);
          const resumed = yield* send(operations, {
            method: "routine.resume",
            parameters: {
              commandId: "command_routine_resume",
              expectedRevision: paused.routine.revision,
              routineId: routine.id,
            },
          });
          if (resumed.method !== "routine.resume")
            return yield* Effect.die("resume");
          yield* TestClock.adjust("16 minutes");
          yield* scheduler.idle;
          expect(launches.count()).toBe(2);
          expect(fires(database).map((fire) => fire.scheduledAt)).toEqual([
            "2026-10-03T10:15:00.000Z",
            "2026-10-03T11:30:00.000Z",
          ]);
          yield* Fiber.interrupt(loop);
        }),
      ),
  );

  it.effect(
    "E4: a paused event routine fires nothing, and a resumed one does not replay what it missed",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, launches, loop, operations, routine, scheduler } =
            yield* setupEvents((db) => recordingLauncher(db, "completed"));
          const pass = TestClock.adjust("10 seconds").pipe(
            Effect.andThen(scheduler.idle),
          );
          yield* appendStatusEvent(database, "session_a");
          yield* pass;
          expect(launches.count()).toBe(1);
          const paused = yield* send(operations, {
            method: "routine.pause",
            parameters: {
              commandId: "command_routine_pause",
              expectedRevision: routine.revision,
              routineId: routine.id,
            },
          });
          if (paused.method !== "routine.pause")
            return yield* Effect.die("pause");
          yield* appendStatusEvent(database, "session_b");
          yield* pass;
          expect(launches.count()).toBe(1);
          const resumed = yield* send(operations, {
            method: "routine.resume",
            parameters: {
              commandId: "command_routine_resume",
              expectedRevision: paused.routine.revision,
              routineId: routine.id,
            },
          });
          if (resumed.method !== "routine.resume")
            return yield* Effect.die("resume");
          yield* pass;
          expect(launches.count()).toBe(1);
          const after = yield* appendStatusEvent(database, "session_c");
          yield* pass;
          expect(launches.count()).toBe(2);
          expect(eventFires(database)).toHaveLength(2);
          expect(eventFires(database).at(-1)?.eventId).toBe(after);
          yield* Fiber.interrupt(loop);
        }),
      ),
  );

  it.effect("fires a 15-minute schedule exactly 4 times in an hour", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { database, launches, loop, scheduler } = yield* setup((db) =>
          recordingLauncher(db, "completed"),
        );
        yield* TestClock.adjust("1 hour");
        yield* scheduler.idle;
        expect(launches.count()).toBe(4);
        expect(fires(database).map((fire) => fire.scheduledAt)).toEqual([
          "2026-10-03T10:15:00.000Z",
          "2026-10-03T10:30:00.000Z",
          "2026-10-03T10:45:00.000Z",
          "2026-10-03T11:00:00.000Z",
        ]);
        yield* Fiber.interrupt(loop);
      }),
    ),
  );

  it.effect(
    "skips a fire while the previous turn is unsettled, then resumes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, launches, loop, scheduler } = yield* setup((db) =>
            recordingLauncher(db, "running"),
          );
          yield* TestClock.adjust("31 minutes");
          yield* scheduler.idle;
          expect(launches.count()).toBe(1);
          expect(
            fires(database).map(({ outcome, reason }) => [outcome, reason]),
          ).toEqual([
            ["started", ""],
            ["skipped", "overlap"],
          ]);
          completeAllTurns(database);
          yield* TestClock.adjust("15 minutes");
          yield* scheduler.idle;
          expect(launches.count()).toBe(2);
          yield* Fiber.interrupt(loop);
        }),
      ),
  );

  it.effect(
    "gives at most one catch-up for fires missed during an outage",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, launches, loop, operations, scheduler } =
            yield* setup((db) => recordingLauncher(db, "completed"));
          yield* Fiber.interrupt(loop);
          yield* TestClock.adjust("50 minutes");
          expect(launches.count()).toBe(0);
          const restarted = yield* Effect.forkChild(scheduler.run);
          yield* TestClock.adjust("10 seconds");
          yield* scheduler.idle;
          expect(launches.count()).toBe(1);
          expect(fires(database)).toHaveLength(1);
          expect(
            yield* operations.executeRoutineRequest(actorId, {
              method: "routine.list",
              parameters: { limit: 10 },
            }),
          ).toMatchObject({
            items: [{ nextFireAt: "2026-10-03T11:00:00.000Z" }],
          });
          yield* Fiber.interrupt(restarted);
        }),
      ),
  );

  it.effect("fails a fire on a held Project with the typed reason", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { database, launches, loop, scheduler } = yield* setup((db) =>
          recordingLauncher(db, "completed"),
        );
        database.exec(
          `INSERT INTO holds(hold_id, reason, running, state, revision, created_at, updated_at)
           VALUES ('hold_${"a".repeat(32)}', 'Freeze', 'keep', 'active', 1, '${START}', '${START}');
           INSERT INTO hold_targets(hold_id, target_kind, target_id, position)
           VALUES ('hold_${"a".repeat(32)}', 'project', 'project_01', 0);`,
        );
        yield* TestClock.adjust("16 minutes");
        yield* scheduler.idle;
        expect(launches.count()).toBe(0);
        expect(fires(database)).toMatchObject([
          { outcome: "failed", reason: "held" },
        ]);
        yield* Fiber.interrupt(loop);
      }),
    ),
  );

  it.effect("fails a fire on a disabled Connection with the typed reason", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(START));
        const database = makeSessionTestDatabase();
        database
          .prepare(
            `INSERT INTO connections(connection_id, name, executor, config_root_kind,
               config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
             VALUES ('connection_1', 'one', 'codex-cli', 'system-default', NULL,
               'enabled', 2, 1, ?, ?)`,
          )
          .run(START, START);
        const operations = makeRoutineDatabaseOperations(
          database,
          yield* Semaphore.make(1),
        );
        const launches = recordingLauncher(database, "completed");
        const scheduler = yield* makeRoutineScheduler({
          launch: launches.launch,
          stop: () => Effect.void,
          store: operations,
        });
        yield* createRoutine(operations, { connectionId: "connection_1" });
        database.exec(
          "UPDATE connections SET state = 'disabled', revision = 2",
        );
        const loop = yield* Effect.forkChild(scheduler.run);
        yield* TestClock.adjust("16 minutes");
        yield* scheduler.idle;
        expect(launches.count()).toBe(0);
        expect(fires(database)).toMatchObject([
          { outcome: "failed", reason: "connection_disabled" },
        ]);
        yield* Fiber.interrupt(loop);
      }),
    ),
  );

  it.effect("records a launch failure with its typed reason", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { database, loop, scheduler } = yield* setup(() => ({
          count: () => 0,
          launch: () =>
            Effect.fail(
              new RoutineLaunchFailure({ reason: "workspace_unavailable" }),
            ),
        }));
        yield* TestClock.adjust("16 minutes");
        yield* scheduler.idle;
        expect(fires(database)).toMatchObject([
          { outcome: "failed", reason: "workspace_unavailable" },
        ]);
        yield* Fiber.interrupt(loop);
      }),
    ),
  );

  it.effect("keeps firing the other routines when one claim fails", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { database, launches, loop, operations, routine, scheduler } =
          yield* setup((db) => recordingLauncher(db, "completed"));
        yield* createRoutine(operations, DEFAULT_TEMPLATE, "command_healthy");
        database
          .prepare(
            `INSERT INTO routine_fires(fire_id, routine_id, scheduled_at, outcome,
               reason, recorded_at, updated_at)
             VALUES (?, ?, '2026-10-03T10:15:00.000Z', 'failed', 'held', ?, ?)`,
          )
          .run(`fire_${"e".repeat(32)}`, routine.id, START, START);
        yield* TestClock.adjust("16 minutes");
        yield* scheduler.idle;
        expect(launches.count()).toBe(1);
        expect(fires(database)).toMatchObject([
          { outcome: "failed", reason: "held" },
          { outcome: "started", scheduledAt: "2026-10-03T10:15:00.000Z" },
        ]);
        yield* Fiber.interrupt(loop);
      }),
    ),
  );

  it.effect(
    "retries only the settlement when the store is down, and never reruns the launch",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, launches, loop, scheduler } = yield* setup(
            (db) => recordingLauncher(db, "completed"),
            "record",
            flakySettle(6, "storage_failed"),
          );
          yield* TestClock.adjust("15 minutes");
          expect(fires(database)).toMatchObject([{ outcome: "launching" }]);
          yield* advanceSeconds(31);
          yield* scheduler.idle;
          expect(launches.count()).toBe(1);
          expect(fires(database)).toMatchObject([
            { outcome: "started", sessionId: "session_fire_1" },
          ]);
          yield* Fiber.interrupt(loop);
        }),
      ),
  );

  it.effect("stops retrying a settlement the fire no longer accepts", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { launches, loop, scheduler } = yield* setup(
          (db) => recordingLauncher(db, "completed"),
          "record",
          flakySettle(Infinity, "storage_conflict"),
        );
        yield* TestClock.adjust("16 minutes");
        yield* scheduler.idle;
        expect(launches.count()).toBe(1);
        yield* Fiber.interrupt(loop);
      }),
    ),
  );

  it.effect(
    "holds a saturated fire for the next tick and admits it when capacity frees 5 seconds later",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const capacity: Capacity = { free: false };
          const { database, launches, loop, scheduler } = yield* setup(
            gatedLauncher(capacity),
          );
          yield* TestClock.adjust("15 minutes");
          expect(fires(database)).toMatchObject([
            { outcome: "launching", scheduledAt: "2026-10-03T10:15:00.000Z" },
          ]);
          capacity.free = true;
          yield* advanceSeconds(5);
          yield* scheduler.idle;
          expect(fires(database)).toMatchObject([
            { outcome: "started", scheduledAt: "2026-10-03T10:15:00.000Z" },
          ]);
          expect(launches.count()).toBe(2);
          expect(settledAt(database)).toEqual(["2026-10-03T10:15:05.000Z"]);
          yield* Fiber.interrupt(loop);
        }),
      ),
  );

  it.effect(
    "spends one 32-attempt budget a tick on pending retries and fresh claims together, and drops no deferred routine",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const capacity: Capacity = { free: false };
          const { database, launches, loop, operations, scheduler } =
            yield* setup(gatedLauncher(capacity));
          yield* createFleet(database, operations, { projects: 2, total: 40 });
          yield* TestClock.adjust("15 minutes");
          yield* advanceSeconds(1);
          expect(launches.count()).toBe(32);
          const perTick = yield* attemptsPerTick(launches, 3);
          expect(perTick).toEqual([32, 32, 32]);
          capacity.free = true;
          yield* advanceSeconds(15);
          yield* scheduler.idle;
          expect(
            fires(database).filter(({ outcome }) => outcome === "started"),
          ).toHaveLength(40);
          yield* Fiber.interrupt(loop);
        }),
      ),
  );

  it.effect(
    "starts every fresh claim within ceil(due / 32) ticks while pending fires fill the queue",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const capacity: Capacity = { free: false };
          const { database, launches, loop, operations, scheduler } =
            yield* setup(gatedLauncher(capacity));
          yield* createFleet(database, operations, { projects: 4, total: 80 });
          yield* TestClock.adjust("15 minutes");
          expect(fires(database)).toHaveLength(32);
          yield* advanceSeconds(11);
          expect(fires(database)).toHaveLength(80);
          expect(launches.count()).toBe(96);
          capacity.free = true;
          yield* advanceSeconds(15);
          yield* scheduler.idle;
          expect(
            fires(database).filter(({ outcome }) => outcome === "started"),
          ).toHaveLength(80);
          yield* Fiber.interrupt(loop);
        }),
      ),
  );

  it.effect(
    "fails a fire the full Node never admits once its 10-minute wait ends, with the typed reason",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, launches, loop, scheduler } = yield* setup(
            failingLauncher("saturated"),
          );
          yield* TestClock.adjust("1495 seconds");
          expect(fires(database)).toMatchObject([{ outcome: "launching" }]);
          yield* advanceSeconds(6);
          yield* scheduler.idle;
          expect(fires(database)).toMatchObject([
            { outcome: "failed", reason: "saturated" },
          ]);
          expect(launches.count()).toBe(120);
          yield* Fiber.interrupt(loop);
        }),
      ),
  );

  it.effect(
    "fails each pending fire by its own 10-minute deadline when 40 fires wait and every attempt takes 6 seconds",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const capacity: Capacity = { free: false, seconds: 6 };
          const { database, loop, operations } = yield* setup(
            gatedLauncher(capacity),
          );
          yield* createFleet(database, operations, { projects: 2, total: 40 });
          yield* TestClock.adjust("15 minutes");
          yield* advanceSeconds(9 * 60 + 59);
          expect(fires(database)).toHaveLength(40);
          expect(
            fires(database).filter(({ outcome }) => outcome === "failed"),
          ).toHaveLength(0);
          yield* advanceSeconds(12);
          expect(
            fires(database).filter(
              ({ outcome, reason }) =>
                outcome === "failed" && reason === "saturated",
            ),
          ).toHaveLength(40);
          expect(
            settledAt(database).every(
              (at) =>
                at >= "2026-10-03T10:25:00.000Z" &&
                at <= "2026-10-03T10:25:10.000Z",
            ),
          ).toBe(true);
          yield* Fiber.interrupt(loop);
        }),
      ),
    { timeout: 30_000 },
  );

  it.effect(
    "never retries a fire whose deadline passed while the claim waited, even when capacity frees",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const capacity: Capacity = { free: false };
          const delay = { seconds: 0 };
          const { database, loop } = yield* setup(
            gatedLauncher(capacity),
            "record",
            slowClaim(delay),
          );
          yield* TestClock.adjust("15 minutes");
          yield* advanceSeconds(594);
          capacity.seconds = 6;
          yield* advanceSeconds(1);
          capacity.free = true;
          delay.seconds = 3;
          yield* advanceSeconds(10);
          expect(fires(database)).toMatchObject([
            { outcome: "failed", reason: "saturated" },
          ]);
          yield* Fiber.interrupt(loop);
        }),
      ),
  );

  it.effect("stops future fires within one tick of a disable", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { database, launches, loop, operations, routine, scheduler } =
          yield* setup((db) => recordingLauncher(db, "completed"));
        yield* TestClock.adjust("16 minutes");
        yield* scheduler.idle;
        expect(launches.count()).toBe(1);
        yield* disableRoutine(operations, routine);
        yield* TestClock.adjust("2 hours");
        yield* scheduler.idle;
        expect(launches.count()).toBe(1);
        expect(fires(database)).toHaveLength(1);
        yield* Fiber.interrupt(loop);
      }),
    ),
  );

  it.effect(
    "marks a fire left launching by a crash as outcome unknown at start",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, launches, loop, scheduler } = yield* setup((db) =>
            recordingLauncher(db, "completed"),
          );
          yield* Fiber.interrupt(loop);
          database.exec(
            `INSERT INTO routine_fires(fire_id, routine_id, scheduled_at, outcome, recorded_at, updated_at)
           SELECT 'fire_${"c".repeat(32)}', routine_id, '${START}', 'launching', '${START}', '${START}'
           FROM routines`,
          );
          const restarted = yield* Effect.forkChild(scheduler.run);
          yield* TestClock.adjust("1 second");
          expect(fires(database)).toMatchObject([
            { outcome: "failed", reason: "outcome_unknown" },
          ]);
          expect(launches.count()).toBe(0);
          yield* Fiber.interrupt(restarted);
        }),
      ),
  );

  it.effect(
    "fails an event fire left launching by a crash as outcome unknown at start, and fires again on the next matching event",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, launches, loop, operations, scheduler } =
            yield* setupEvents((db) => recordingLauncher(db, "completed"));
          yield* Fiber.interrupt(loop);
          const lost = yield* appendStatusEvent(database, "session_a");
          yield* operations.claimDueRoutineFires(32);
          expect(eventFires(database)).toEqual([
            { eventId: lost, missed: 0, outcome: "launching" },
          ]);
          const restarted = yield* Effect.forkChild(scheduler.run);
          yield* TestClock.adjust("1 second");
          expect(fires(database)).toMatchObject([
            { outcome: "failed", reason: "outcome_unknown" },
          ]);
          expect(launches.count()).toBe(0);
          const next = yield* appendStatusEvent(database, "session_b");
          yield* TestClock.adjust("10 seconds");
          yield* scheduler.idle;
          expect(launches.count()).toBe(1);
          expect(eventFires(database)).toEqual([
            { eventId: lost, missed: 0, outcome: "failed" },
            { eventId: next, missed: 0, outcome: "started" },
          ]);
          yield* Fiber.interrupt(restarted);
        }),
      ),
  );

  it.effect(
    "recovers the first turn its own scheduler sent to the fire's Session, and stops that Session once the turn settles",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, loop, routine, scheduler, stopped } = yield* setup(
            (db) => recordingLauncher(db, "completed"),
          );
          yield* Fiber.interrupt(loop);
          insertSession(database, "session_sent");
          leaveLaunching(database, "session_sent");
          sendCrashedFireTurn(database, {
            actorId: schedulerActor(routine.id),
            sessionId: "session_sent",
          });
          const restarted = yield* Effect.forkChild(scheduler.run);
          yield* TestClock.adjust("1 second");
          yield* scheduler.idle;
          expect(
            database
              .prepare(
                "SELECT outcome, session_id AS sessionId, turn_id AS turnId FROM routine_fires",
              )
              .all(),
          ).toMatchObject([
            {
              outcome: "started",
              sessionId: "session_sent",
              turnId: "turn_session_sent",
            },
          ]);
          expect(stopped).toEqual([]);
          completeAllTurns(database);
          yield* TestClock.adjust("10 seconds");
          yield* scheduler.idle;
          expect(stopped).toEqual(["session_sent"]);
          yield* Fiber.interrupt(restarted);
        }),
      ),
  );

  /**
   * A turn that shares the fire's command id but is not the fire's own send
   * leaves the fire unknown, and the Session that turn lives in is never
   * stopped as automation.
   */
  const staysUnknown = (
    name: string,
    arrange: (database: DatabaseSync, routineId: string) => string,
  ): void => {
    it.effect(name, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, loop, routine, scheduler, stopped } = yield* setup(
            (db) => recordingLauncher(db, "completed"),
          );
          yield* Fiber.interrupt(loop);
          insertSession(database, "session_person");
          const attached = arrange(database, routine.id);
          const restarted = yield* Effect.forkChild(scheduler.run);
          yield* TestClock.adjust("1 second");
          yield* scheduler.idle;
          completeAllTurns(database);
          yield* TestClock.adjust("10 seconds");
          yield* scheduler.idle;
          expect(
            database
              .prepare(
                `SELECT outcome, reason, COALESCE(session_id, '') AS sessionId,
                   COALESCE(turn_id, '') AS turnId FROM routine_fires`,
              )
              .all(),
          ).toMatchObject([
            {
              outcome: "failed",
              reason: "outcome_unknown",
              sessionId: attached,
              turnId: "",
            },
          ]);
          expect(stopped).not.toContain("session_person");
          yield* Fiber.interrupt(restarted);
        }),
      ),
    );
  };

  staysUnknown(
    "leaves a fire unknown when a person sent its command id to another Session",
    (database) => {
      insertSession(database, "session_fire");
      leaveLaunching(database, "session_fire");
      sendCrashedFireTurn(database, {
        actorId: "actor_local_user",
        sessionId: "session_person",
      });
      return "session_fire";
    },
  );

  staysUnknown(
    "leaves a fire unknown when a person sent its command id to the fire's own Session",
    (database) => {
      leaveLaunching(database, "session_person");
      sendCrashedFireTurn(database, {
        actorId: "actor_local_user",
        sessionId: "session_person",
      });
      return "session_person";
    },
  );

  staysUnknown(
    "leaves a fire unknown when the scheduler's turn went to a Session the fire never attached",
    (database, routineId) => {
      insertSession(database, "session_fire");
      leaveLaunching(database, "session_fire");
      sendCrashedFireTurn(database, {
        actorId: schedulerActor(routineId),
        sessionId: "session_person",
      });
      return "session_fire";
    },
  );

  staysUnknown(
    "leaves a fire unknown when it never attached a Session",
    (database, routineId) => {
      leaveLaunching(database);
      sendCrashedFireTurn(database, {
        actorId: schedulerActor(routineId),
        sessionId: "session_person",
      });
      return "";
    },
  );

  staysUnknown(
    "leaves a fire unknown when another routine's scheduler sent the turn",
    (database) => {
      leaveLaunching(database, "session_person");
      sendCrashedFireTurn(database, {
        actorId: schedulerActor(`routine_${"z".repeat(32)}`),
        sessionId: "session_person",
      });
      return "session_person";
    },
  );

  staysUnknown(
    "leaves a fire unknown when its command id belongs to another method",
    (database, routineId) => {
      leaveLaunching(database, "session_person");
      sendCrashedFireTurn(database, {
        actorId: schedulerActor(routineId),
        method: "session.start",
        sessionId: "session_person",
      });
      return "session_person";
    },
  );

  it.effect(
    "stops the Session once its first turn settles, and not before",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, loop, scheduler, stopped } = yield* setup((db) =>
            recordingLauncher(db, "running"),
          );
          yield* TestClock.adjust("16 minutes");
          yield* scheduler.idle;
          expect(stopped).toEqual([]);
          completeAllTurns(database);
          yield* TestClock.adjust("10 seconds");
          yield* scheduler.idle;
          expect(stopped).toEqual(["session_fire_1"]);
          yield* TestClock.adjust("10 seconds");
          yield* scheduler.idle;
          expect(stopped).toEqual(["session_fire_1"]);
          yield* Fiber.interrupt(loop);
        }),
      ),
  );

  it.effect("hands the stop the Session revision the query read", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { database, loop, scheduler, targets } = yield* setup((db) =>
          recordingLauncher(db, "running"),
        );
        yield* TestClock.adjust("16 minutes");
        yield* scheduler.idle;
        completeAllTurns(database);
        database.exec("UPDATE sessions SET revision = 7");
        yield* TestClock.adjust("10 seconds");
        yield* scheduler.idle;
        expect(targets).toMatchObject([
          { revision: "7", sessionId: "session_fire_1" },
        ]);
        yield* Fiber.interrupt(loop);
      }),
    ),
  );

  it.effect("leaves a Session alone once anyone else has sent it a turn", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { database, loop, scheduler, stopped } = yield* setup((db) =>
          recordingLauncher(db, "running"),
        );
        yield* TestClock.adjust("16 minutes");
        yield* scheduler.idle;
        completeAllTurns(database);
        insertTurn(database, {
          sessionId: "session_fire_1",
          state: "completed",
          turnId: "turn_person_1",
        });
        yield* TestClock.adjust("30 seconds");
        yield* scheduler.idle;
        expect(stopped).toEqual([]);
        yield* Fiber.interrupt(loop);
      }),
    ),
  );

  it.effect("stops the Session a failed fire created", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { database, loop, scheduler, stopped } = yield* setup(
          failingLauncher("launch_failed"),
        );
        yield* TestClock.adjust("16 minutes");
        yield* scheduler.idle;
        yield* TestClock.adjust("10 seconds");
        yield* scheduler.idle;
        expect(fires(database)).toMatchObject([
          {
            outcome: "failed",
            reason: "launch_failed",
            sessionId: "session_fire_1",
          },
        ]);
        expect(stopped).toEqual(["session_fire_1"]);
        yield* Fiber.interrupt(loop);
      }),
    ),
  );

  it.effect(
    "records a saturated failure with its Session and leaves no fire launching",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, loop, scheduler } = yield* setup(
            failingLauncher("saturated"),
          );
          yield* TestClock.adjust("41 minutes");
          yield* scheduler.idle;
          expect(
            fires(database).map(({ outcome, reason, sessionId }) => [
              outcome,
              reason,
              sessionId,
            ]),
          ).toEqual([
            ["failed", "saturated", "session_fire_1"],
            ["failed", "saturated", "session_fire_2"],
          ]);
          yield* Fiber.interrupt(loop);
        }),
      ),
  );

  it.effect("keeps firing when a stop crashes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { database, launches, loop, scheduler } = yield* setup(
          (db) => recordingLauncher(db, "completed"),
          "die",
        );
        yield* TestClock.adjust("16 minutes");
        yield* scheduler.idle;
        yield* TestClock.adjust("15 minutes");
        yield* scheduler.idle;
        expect(launches.count()).toBe(2);
        expect(fires(database)).toHaveLength(2);
        yield* Fiber.interrupt(loop);
      }),
    ),
  );
});

type Revised = { readonly id: string; readonly revision: string };

/** Previews a run at the routine's revision; the effect it yields confirms it. */
const runConfirmation = (
  operations: RoutineDatabaseOperations,
  routine: Revised,
  commandId: string,
) =>
  Effect.gen(function* () {
    const parameters = {
      commandId,
      expectedRevision: routine.revision,
      routineId: routine.id,
    };
    const previewed = yield* send(operations, {
      method: "routine.run.preview",
      parameters,
    });
    if (previewed.method !== "routine.run.preview")
      return yield* Effect.die("preview");
    const { inputDigest, proof } = previewed;
    return send(operations, {
      method: "routine.run.confirm",
      parameters: { ...parameters, inputDigest, proof },
    });
  });
/** Previews a run and confirms it, as a person does. */
const runNow = (
  operations: RoutineDatabaseOperations,
  routine: Revised,
  commandId = "command_run",
) => Effect.flatten(runConfirmation(operations, routine, commandId));
const kinds = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT trigger_kind AS kind, outcome, COALESCE(reason, '') AS reason
       FROM routine_fires ORDER BY sequence`,
    )
    .all();

describe("routine schedule kinds", () => {
  const ONCE_AT = "2026-10-03T10:20:00.000Z";
  const EVERY_HALF_HOUR: RoutineSchedule = {
    everyMinutes: 30,
    startsAt: "2026-10-03T09:45:00.000Z",
  };

  it.effect(
    "fires a once routine at its instant, then disables it and never fires it again",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, launches, loop, operations, routine, scheduler } =
            yield* setupSchedule({ at: ONCE_AT }, (db) =>
              recordingLauncher(db, "completed"),
            );
          expect(routine).toMatchObject({
            nextFireAt: ONCE_AT,
            state: "active",
          });
          yield* TestClock.adjust("19 minutes");
          yield* TestClock.adjust("59 seconds");
          yield* scheduler.idle;
          expect(launches.count()).toBe(0);
          yield* TestClock.adjust("1 minute");
          yield* scheduler.idle;
          expect(launches.count()).toBe(1);
          expect(fires(database).map((fire) => fire.scheduledAt)).toEqual([
            ONCE_AT,
          ]);
          expect(yield* nextSlotOf(operations)).toEqual({
            nextFireAt: undefined,
            state: "disabled",
          });
          yield* TestClock.adjust("2 hours");
          yield* scheduler.idle;
          expect(launches.count()).toBe(1);
          expect(fires(database)).toHaveLength(1);
          yield* Fiber.interrupt(loop);
        }),
      ),
  );

  it.effect(
    "runs one bounded catch-up for an interval routine after downtime, and no duplicate after another restart",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, launches, loop, operations, scheduler } =
            yield* setupSchedule(
              { everyMinutes: 15, startsAt: "2026-10-03T09:45:00.000Z" },
              (db) => recordingLauncher(db, "completed"),
            );
          yield* Fiber.interrupt(loop);
          yield* TestClock.adjust("3 hours");
          yield* TestClock.adjust("7 minutes");
          const restarted = yield* Effect.forkChild(scheduler.run);
          yield* TestClock.adjust("10 seconds");
          yield* scheduler.idle;
          expect(launches.count()).toBe(1);
          expect(fires(database).map((fire) => fire.scheduledAt)).toEqual([
            "2026-10-03T13:00:00.000Z",
          ]);
          expect(foldedSlots(database)).toEqual([11]);
          expect(yield* nextSlotOf(operations)).toMatchObject({
            nextFireAt: "2026-10-03T13:15:00.000Z",
          });
          yield* Fiber.interrupt(restarted);
          const again = yield* Effect.forkChild(scheduler.run);
          yield* TestClock.adjust("10 seconds");
          yield* scheduler.idle;
          expect(launches.count()).toBe(1);
          yield* Fiber.interrupt(again);
        }),
      ),
  );

  it.effect(
    "skips an interval step after a restart while the previous run is still going, and fires again once it ends",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, launches, loop, operations, scheduler } =
            yield* setupSchedule(EVERY_HALF_HOUR, (db) =>
              recordingLauncher(db, "running"),
            );
          yield* TestClock.adjust("16 minutes");
          yield* scheduler.idle;
          expect(launches.count()).toBe(1);
          yield* Fiber.interrupt(loop);
          const restarted = yield* makeRoutineScheduler({
            launch: launches.launch,
            stop: () => Effect.void,
            store: operations,
          });
          const loopAfterRestart = yield* Effect.forkChild(restarted.run);
          yield* TestClock.adjust("30 minutes");
          yield* restarted.idle;
          expect(launches.count()).toBe(1);
          expect(
            fires(database).map(({ outcome, reason }) => [outcome, reason]),
          ).toEqual([
            ["started", ""],
            ["skipped", "overlap"],
          ]);
          completeAllTurns(database);
          yield* TestClock.adjust("30 minutes");
          yield* restarted.idle;
          expect(launches.count()).toBe(2);
          yield* Fiber.interrupt(loopAfterRestart);
        }),
      ),
  );

  type ClockCase = {
    readonly advance: Duration.Input;
    readonly name: string;
    readonly next: string;
    readonly schedule: RoutineSchedule;
    readonly slot: string;
    readonly start: string;
  };

  const CLOCK_CASES: readonly ClockCase[] = [
    {
      advance: "1 hour",
      name: "a weekday time on a Friday and moves it to Monday",
      next: "2026-10-12T07:00:00.000Z",
      schedule: { expression: "0 9 * * 1-5", timezone: "Europe/Paris" },
      slot: "2026-10-09T07:00:00.000Z",
      start: "2026-10-09T06:00:00.000Z",
    },
    {
      advance: "40 minutes",
      name: "a time the clock skips once, shifted by the change",
      next: "2026-03-30T00:30:00.000Z",
      schedule: { expression: "30 2 * * *", timezone: "Europe/Paris" },
      slot: "2026-03-29T01:30:00.000Z",
      start: "2026-03-29T00:59:00.000Z",
    },
    {
      advance: "80 minutes",
      name: "a time the clock repeats once, at its first pass",
      next: "2026-10-26T01:30:00.000Z",
      schedule: { expression: "30 2 * * *", timezone: "Europe/Paris" },
      slot: "2026-10-25T00:30:00.000Z",
      start: "2026-10-25T00:25:00.000Z",
    },
  ];

  CLOCK_CASES.forEach(({ advance, name, next, schedule, slot, start }) => {
    it.effect(
      `fires ${name}`,
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const { database, launches, loop, operations, scheduler } =
              yield* setupSchedule(
                schedule,
                (db) => recordingLauncher(db, "completed"),
                start,
              );
            yield* TestClock.adjust(advance);
            yield* scheduler.idle;
            expect(launches.count()).toBe(1);
            expect(fires(database).map((fire) => fire.scheduledAt)).toEqual([
              slot,
            ]);
            expect(yield* nextSlotOf(operations)).toMatchObject({
              nextFireAt: next,
            });
            yield* Fiber.interrupt(loop);
          }),
        ),
      { timeout: 30_000 },
    );
  });
});

describe("manual routine fire", () => {
  const SLOT = "2026-10-03T10:15:00.000Z";

  it.effect("launches at the next tick through the scheduler's launcher", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { database, launches, loop, operations, routine, scheduler } =
          yield* setup((db) => recordingLauncher(db, "completed"));
        yield* runNow(operations, routine);
        yield* TestClock.adjust("5 seconds");
        yield* scheduler.idle;
        expect(launches.count()).toBe(1);
        expect(kinds(database)).toEqual([
          { kind: "manual", outcome: "started", reason: "" },
        ]);
        yield* Fiber.interrupt(loop);
      }),
    ),
  );

  it.effect.each(["runFirst", "tickFirst", "together"] as const)(
    "launches once when a run and the cron slot meet at one instant (%s)",
    (order) =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, launches, loop, operations, routine, scheduler } =
            yield* setup((db) => recordingLauncher(db, "running"));
          yield* Fiber.interrupt(loop);
          yield* TestClock.setTime(Date.parse(SLOT));
          const run = Effect.exit(runNow(operations, routine));
          const orders = {
            runFirst: Effect.tap(run, () => scheduler.tick),
            tickFirst: scheduler.tick.pipe(Effect.andThen(run)),
            together: Effect.all([run, scheduler.tick], {
              concurrency: "unbounded",
            }).pipe(Effect.map(([exit]) => exit)),
          };
          const ran = yield* orders[order];
          yield* scheduler.idle;
          expect(launches.count()).toBe(1);
          const recorded = kinds(database);
          expect(
            recorded.filter(({ outcome }) => outcome === "started"),
          ).toHaveLength(1);
          if (ran._tag === "Failure")
            expect(recorded).toEqual([
              { kind: "cron", outcome: "started", reason: "" },
            ]);
          else
            expect(recorded).toEqual([
              { kind: "manual", outcome: "started", reason: "" },
              { kind: "cron", outcome: "skipped", reason: "overlap" },
            ]);
          if (order === "tickFirst")
            expect(ran).toMatchObject({
              _tag: "Failure",
              cause: { reasons: [{ error: { code: "routine_busy" } }] },
            });
        }),
      ),
  );

  it.effect(
    "waits across a restart until a tick claims it, then launches once",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, launches, loop, operations, routine, scheduler } =
            yield* setup((db) => recordingLauncher(db, "completed"));
          yield* Fiber.interrupt(loop);
          yield* runNow(operations, routine);
          expect(yield* operations.failStaleRoutineLaunches()).toBe(0);
          const restarted = yield* Effect.forkChild(scheduler.run);
          yield* TestClock.adjust("5 seconds");
          yield* scheduler.idle;
          expect(launches.count()).toBe(1);
          expect(kinds(database)).toEqual([
            { kind: "manual", outcome: "started", reason: "" },
          ]);
          yield* Fiber.interrupt(restarted);
        }),
      ),
  );

  it.effect(
    "answers two concurrent confirmations of one run with one fire and one receipt",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, loop, operations, routine } = yield* setup((db) =>
            recordingLauncher(db, "completed"),
          );
          yield* Fiber.interrupt(loop);
          const confirm = yield* runConfirmation(
            operations,
            routine,
            "command_run_race",
          );
          const answers = yield* Effect.all([confirm, confirm], {
            concurrency: "unbounded",
          });
          const ran = answers.map((answer) =>
            answer.method === "routine.run.confirm" ? answer : undefined,
          );
          expect(ran.map((answer) => answer?.delivery).toSorted()).toEqual([
            "duplicate",
            "new",
          ]);
          expect(ran[0]?.receipt).toEqual(ran[1]?.receipt);
          expect(ran[0]?.fire).toEqual(ran[1]?.fire);
          expect(kinds(database)).toEqual([
            { kind: "manual", outcome: "launching", reason: "" },
          ]);
        }),
      ),
  );

  it.effect("records a claimed launch a crash cut short as unknown", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { database, loop, operations, routine } = yield* setup((db) =>
          recordingLauncher(db, "completed"),
        );
        yield* Fiber.interrupt(loop);
        yield* runNow(operations, routine);
        yield* operations.claimDueRoutineFires(32);
        expect(yield* operations.failStaleRoutineLaunches()).toBe(1);
        expect(kinds(database)).toEqual([
          { kind: "manual", outcome: "failed", reason: "outcome_unknown" },
        ]);
      }),
    ),
  );
});

describe("continue routine launch", () => {
  const agentId = `agent_${"a".repeat(32)}`;

  it.effect.each([
    ["disables the Agent", "agent_disabled"],
    ["archives the home Session", "home_session_unavailable"],
  ] as const)(
    "fails a claimed fire at its launch, sending nothing, once a person %s",
    ([change, reason]) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(START));
        const database = makeSessionTestDatabase();
        const operations = makeRoutineDatabaseOperations(
          database,
          yield* Semaphore.make(1),
        );
        seedTestAgent(database, {
          agentId,
          homeSessionId: "session_home",
          projectId: "project_01",
        });
        seedTestAgentSession(database, { agentId, sessionId: "session_home" });
        yield* createRoutine(operations, { agentId, mode: "continue" });
        yield* TestClock.adjust("15 minutes");
        const [fire] = (yield* operations.claimDueRoutineFires(32)).claimed;
        if (fire === undefined) return yield* Effect.die("claim");
        expect(fire.homeSessionId).toBe("session_home");
        if (change === "disables the Agent")
          disableTestAgent(database, agentId, START);
        else
          database
            .prepare("UPDATE sessions SET archived_at = ? WHERE session_id = ?")
            .run(START, "session_home");
        const launch = makeRoutineLauncher({
          attachSession: operations.attachRoutineFireSession,
          execute: () => Effect.die("The launch sent a request."),
          judgeFire: operations.judgeRoutineFire,
        });
        expect((yield* Effect.flip(launch(fire))).reason).toBe(reason);
      }),
  );
});
