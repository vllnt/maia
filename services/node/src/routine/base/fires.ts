import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type AgentRecord,
  protocolErrorCodeSchema,
  type Routine,
  type RoutineFire,
  routineFireSchema,
  type RoutineTemplate,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { readAgent } from "../../agents/record/index.js";
import {
  journalHead,
  type KindEvent,
  listKindEventsBetween,
} from "../../events/index.js";
import {
  findActiveHold,
  heldError,
  requireActiveProject,
} from "../../hold/index.js";
import { nodeAutomationActorId } from "../../node-automation/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  AUTO_RESUME_ACTOR_ID,
  autoResumeCommandId,
} from "../../session/resume/index.js";
import { MAX_SIGNED_SQLITE_INTEGER } from "../../storage/journal/index.js";
import {
  type StoreConnection,
  storeConnection,
} from "../../storage/transaction/index.js";
import {
  agentDisabled,
  homeSessionOf,
  homeSessionUnavailable,
  lacksHomeSession,
  targetSessionOf,
} from "../home-session/index.js";
import { type DueSlot, dueSlot, parseSchedule } from "../schedule/index.js";

import type { RoutineRequest, RoutineResult } from "./contract.js";
import {
  readRoutine,
  ROUTINE_ROW_SELECT,
  routineFromRow,
  sequenceOfCursor,
} from "./record.js";

type FireReason = NonNullable<RoutineFire["reason"]>;
/** The reasons a fire fails for; an overlap or a precheck skips it instead. */
type FailedReason = Exclude<FireReason, "overlap" | "precheck_skipped">;

/** A routine's precheck as a person confirmed it. */
export type RoutinePrecheck = NonNullable<Routine["precheck"]>;

/**
 * A fire the Node claimed and still has to launch. A fire of a routine that
 * continues carries the home Session its claim found, which the launch sends to.
 * A time fire of a routine with a precheck carries it, and runs it first.
 */
export type ClaimedFire = {
  readonly fireId: string;
  readonly homeSessionId?: string;
  readonly precheck?: RoutinePrecheck;
  readonly routineId: string;
  readonly scheduledAt: string;
  readonly template: RoutineTemplate;
};

export type FireSettlement =
  | {
      readonly outcome: "failed";
      readonly reason: FailedReason;
    }
  | { readonly outcome: "skipped"; readonly reason: "precheck_skipped" }
  | {
      readonly outcome: "started";
      readonly sessionId: string;
      readonly turnId: string;
    };

const nullable = Schema.NullOr(Schema.String);
const decodeFireRow = Schema.decodeUnknownSync(
  Schema.Struct({
    eventId: nullable,
    failureCode: nullable,
    failureMessage: nullable,
    failureReason: nullable,
    id: Schema.String,
    missed: Schema.NullOr(Schema.BigInt),
    outcome: Schema.String,
    reason: nullable,
    recordedAt: Schema.String,
    routineId: Schema.String,
    scheduledAt: Schema.String,
    sequence: Schema.BigInt,
    sessionId: nullable,
    triggerKind: Schema.String,
    turnId: nullable,
    turnState: nullable,
  }),
);

/**
 * A fire's cause is its first turn's; a fire with no turn takes its failed
 * Session's start failure, as `session show` reads it, so a launch that
 * failed says why.
 */
const FIRE_SELECT = `SELECT f.fire_id AS id, f.event_id AS eventId, f.missed,
  f.outcome, f.reason, f.recorded_at AS recordedAt, f.routine_id AS routineId,
  f.scheduled_at AS scheduledAt, f.sequence, f.session_id AS sessionId,
  f.trigger_kind AS triggerKind, f.turn_id AS turnId,
  t.state AS turnState, t.failure_reason AS failureReason,
  COALESCE(t.failure_code, a.failure_code) AS failureCode,
  COALESCE(t.failure_message, a.failure_message) AS failureMessage
  FROM routine_fires f LEFT JOIN session_turns t ON t.turn_id = f.turn_id
  LEFT JOIN session_runtime_activations a ON f.turn_id IS NULL
    AND a.session_id = f.session_id AND a.failure_code IS NOT NULL
    AND EXISTS (SELECT 1 FROM sessions s
      WHERE s.session_id = f.session_id AND s.state = 'failed')`;

const present = (key: string, value: null | string) =>
  value === null ? {} : { [key]: value };

/** A stored cause the protocol cannot carry reads as no cause, as `turn show` reads it. */
const failureOf = (value: {
  readonly failureCode: null | string;
  readonly failureMessage: null | string;
}) =>
  value.failureCode !== null &&
  value.failureMessage !== null &&
  protocolErrorCodeSchema.safeParse(value.failureCode).success
    ? { failure: { code: value.failureCode, message: value.failureMessage } }
    : {};

const fireFromRow = (row: unknown): RoutineFire => {
  const value = decodeFireRow(row);
  return routineFireSchema.parse({
    ...present("eventId", value.eventId),
    ...failureOf(value),
    ...present("failureReason", value.failureReason),
    id: value.id,
    ...(value.missed === null ? {} : { missed: Number(value.missed) }),
    outcome: value.outcome,
    ...present("reason", value.reason),
    recordedAt: value.recordedAt,
    routineId: value.routineId,
    scheduledAt: value.scheduledAt,
    ...present("sessionId", value.sessionId),
    triggerKind: value.triggerKind,
    ...present("turnId", value.turnId),
    ...present("turnState", value.turnState),
  });
};

/** The routine's newest fires first, at most `limit`. */
export const recentFires = (
  store: StoreConnection,
  routineId: string,
  limit: number,
): readonly RoutineFire[] =>
  store
    .prepare(
      `${FIRE_SELECT} WHERE f.routine_id = ? ORDER BY f.sequence DESC LIMIT ?`,
    )
    .all(routineId, limit)
    .map(fireFromRow);

type RunsRequest = Extract<RoutineRequest, { method: "routine.runs" }>;
type RunsResult = Extract<RoutineResult, { method: "routine.runs" }>;

/**
 * Every routine's fires, or one routine's, newest first. A cursor names the
 * last fire a page returned, so the next page holds the fires before it. An
 * unknown routine fails as `routine.show` does.
 */
export const listFires = (
  store: StoreConnection,
  request: RunsRequest,
): RunsResult => {
  const { afterCursor, limit, routineId } = request.parameters;
  if (routineId !== undefined) readRoutine(store, routineId);
  const rows = store
    .prepare(
      `${FIRE_SELECT} WHERE (? = '' OR f.routine_id = ?) AND f.sequence < ?
     ORDER BY f.sequence DESC LIMIT ?`,
    )
    .all(
      routineId ?? "",
      routineId ?? "",
      afterCursor === undefined
        ? MAX_SIGNED_SQLITE_INTEGER
        : sequenceOfCursor(afterCursor),
      limit + 1,
    );
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  return {
    items: visible.map(fireFromRow),
    method: "routine.runs",
    ...(rows.length > limit && last !== undefined
      ? { nextCursor: `cursor_${decodeFireRow(last).sequence.toString()}` }
      : {}),
  };
};

/**
 * `fire_turns(fire_id, turn_id)`: the turns each fire `seed` selects started,
 * its first turn and every automatic resume the Node sent after a restart cut
 * one of them (D-345). Bind the resume prefix and the Node's actor as ?1, ?2.
 */
const fireTurns = (seed: string) => `WITH RECURSIVE
  fire_turns(fire_id, session_id, turn_id) AS (
    SELECT f.fire_id, f.session_id, f.turn_id FROM routine_fires f
    WHERE f.turn_id IS NOT NULL AND ${seed}
    UNION SELECT c.fire_id, c.session_id, t.turn_id FROM fire_turns c
      JOIN session_turns t ON t.session_id = c.session_id
        AND t.command_id = ?1 || c.turn_id
      JOIN command_receipts r ON r.command_id = t.command_id
        AND r.method = 'turn.send' AND r.actor_id = ?2)`;

const FIRE_TURN_PARAMETERS = [
  autoResumeCommandId(""),
  AUTO_RESUME_ACTOR_ID,
] as const;

const decodeNewest = Schema.decodeUnknownSync(
  Schema.Struct({ fireId: Schema.String, outcome: Schema.String }),
);

/**
 * The newest started or launching fire decides: that fire runs while it
 * launches or while any turn it started, a resumed one too, is live.
 */
const previousFireUnsettled = (
  store: StoreConnection,
  routineId: string,
): boolean => {
  const row = store
    .prepare(
      `SELECT fire_id AS fireId, outcome FROM routine_fires
       WHERE routine_id = ? AND outcome IN ('launching', 'started')
       ORDER BY sequence DESC LIMIT 1`,
    )
    .get(routineId);
  if (row === undefined) return false;
  const newest = decodeNewest(row);
  if (newest.outcome === "launching") return true;
  return (
    store
      .prepare(
        `${fireTurns("f.fire_id = ?3")} SELECT 1 FROM fire_turns c
         JOIN session_turns t ON t.turn_id = c.turn_id
         WHERE t.state IN ('dispatching', 'queued', 'running') LIMIT 1`,
      )
      .get(...FIRE_TURN_PARAMETERS, newest.fireId) !== undefined
  );
};

const connectionDisabled = (
  store: StoreConnection,
  connectionId: string | undefined,
): boolean =>
  connectionId !== undefined &&
  store
    .prepare(
      "SELECT 1 FROM connections WHERE connection_id = ? AND state = 'disabled'",
    )
    .get(connectionId) !== undefined;

type Verdict =
  | { readonly homeSessionId?: string; readonly outcome: "launching" }
  | { readonly outcome: "failed" | "skipped"; readonly reason: FireReason };

/** What the route allows now: the reason a fire fails, or, for a routine that continues, its home Session. */
export type Judgement = {
  readonly blocker?: FailedReason;
  readonly homeSessionId?: string;
};

/**
 * The Session a continue fire sends to: the exact Session the template
 * targets, or else the Agent's home Session.
 */
const sessionOfFire = (
  database: DatabaseSync,
  template: RoutineTemplate,
  agent: AgentRecord | undefined,
): string | undefined => {
  if (template.mode !== "continue") return undefined;
  if (template.sessionId !== undefined)
    return targetSessionOf(database, template).sessionId;
  return agent === undefined
    ? undefined
    : homeSessionOf(database, agent).sessionId;
};

/**
 * What a fire's Session binds now. An Agent names its Connection in its
 * current revision, so the template's own route never applies to it. A routine
 * that continues sends to its target Session or the Agent's home Session instead.
 */
const routeOf = (database: DatabaseSync, template: RoutineTemplate) => {
  const agent =
    template.agentId === undefined
      ? undefined
      : readAgent(database, template.agentId);
  return {
    agent,
    connectionId:
      agent === undefined ? template.connectionId : agent.spec.connectionId,
    homeSessionId: sessionOfFire(database, template, agent),
  };
};

/**
 * A disabled Agent, a missing home Session, a hold or a disabled Connection
 * fails any fire of the routine now.
 */
const judge = (
  database: DatabaseSync,
  template: RoutineTemplate,
): Judgement => {
  const { agent, connectionId, homeSessionId } = routeOf(database, template);
  if (agent !== undefined && agent.state !== "active")
    return { blocker: "agent_disabled" };
  if (lacksHomeSession(template, homeSessionId))
    return { blocker: "home_session_unavailable" };
  const { projectId } = template;
  if (findActiveHold(database, { connectionId, projectId }) !== undefined)
    return { blocker: "held" };
  return connectionDisabled(storeConnection(database), connectionId)
    ? { blocker: "connection_disabled" }
    : { homeSessionId };
};

/**
 * Judges a claimed fire again at launch, as its claim did. A launch can wait
 * for minutes, so a fire whose Agent a person disables meanwhile, or whose home
 * Session the Agent stops naming, fails instead of sending its turn there.
 * A person can also archive the Project after the claim.
 */
export const judgeClaimedFire = (
  database: DatabaseSync,
  { homeSessionId, template }: ClaimedFire,
): Judgement => {
  requireActiveProject(database, template.projectId);
  const judgement = judge(database, template);
  return judgement.blocker === undefined &&
    judgement.homeSessionId !== homeSessionId
    ? { blocker: "home_session_unavailable" }
    : judgement;
};

/** Holds and a disabled Connection fail the fire; an unsettled previous fire skips it. */
const admit = (database: DatabaseSync, routine: Routine): Verdict => {
  const { blocker, homeSessionId } = judge(database, routine.template);
  if (blocker !== undefined) return { outcome: "failed", reason: blocker };
  if (previousFireUnsettled(storeConnection(database), routine.id))
    return { outcome: "skipped", reason: "overlap" };
  return { homeSessionId, outcome: "launching" };
};

/** A slot names its fire, so a repeated claim cannot invent a second one. */
const fireIdOf = (routineId: string, scheduledAt: string): string =>
  `fire_${createHash("sha256").update(`${routineId}|${scheduledAt}`).digest("hex").slice(0, 32)}`;

/** An event names its fire the same way, so one event never fires a routine twice. */
const eventFireIdOf = (routineId: string, eventId: string): string =>
  `fire_${createHash("sha256").update(`event|${routineId}|${eventId}`).digest("hex").slice(0, 32)}`;

type NewFire = {
  /** The newest event an event fire consumed. */
  readonly eventId?: string;
  readonly fireId: string;
  /** The earlier slots or events this fire folds in. */
  readonly missed?: number;
  readonly now: string;
  readonly routineId: string;
  readonly scheduledAt: string;
  readonly triggerKind: "cron" | "event";
  readonly verdict: Verdict;
};

/** An empty string and a zero stand for an absent column, which `NULLIF` stores as NULL. */
const insertFire = (store: StoreConnection, fire: NewFire): void => {
  const {
    eventId,
    fireId,
    missed,
    now,
    routineId,
    scheduledAt,
    triggerKind,
    verdict,
  } = fire;
  store
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, trigger_kind, scheduled_at,
         missed, event_id, outcome, reason, recorded_at, updated_at)
       VALUES (?, ?, ?, ?, NULLIF(?, 0), NULLIF(?, ''), ?, NULLIF(?, ''), ?, ?)`,
    )
    .run(
      fireId,
      routineId,
      triggerKind,
      scheduledAt,
      BigInt(missed ?? 0),
      eventId ?? "",
      verdict.outcome,
      "reason" in verdict ? verdict.reason : "",
      now,
      now,
    );
};

/** The fire a verdict launches, or nothing for a failed or skipped one. */
const launchOf = (
  verdict: Verdict,
  fire: Omit<ClaimedFire, "homeSessionId">,
): readonly ClaimedFire[] =>
  verdict.outcome === "launching"
    ? [{ ...fire, homeSessionId: verdict.homeSessionId }]
    : [];

/**
 * Moves a routine past the slot it fired. A routine with no slot left, a once
 * routine that fired, disables itself, which keeps its fire as the record and
 * frees its place among the Project's live routines.
 */
const moveToNextSlot = (
  store: StoreConnection,
  target: { readonly id: string; readonly now: string },
  due: DueSlot,
): void => {
  const { id, now } = target;
  if (due.next === undefined)
    store
      .prepare(
        `UPDATE routines SET state = 'disabled', next_fire_at = NULL,
           updated_at = ? WHERE routine_id = ?`,
      )
      .run(now, id);
  else
    store
      .prepare("UPDATE routines SET next_fire_at = ? WHERE routine_id = ?")
      .run(due.next, id);
};

/**
 * Records the due routine's one fire and moves it to its next slot, inside the
 * caller's transaction. The caller launches a fire that comes back launching.
 */
const claimOne = (
  database: DatabaseSync,
  routine: Routine,
  now: string,
): readonly ClaimedFire[] => {
  const { id, nextFireAt, precheck, schedule, template } = routine;
  const due = dueSlot(parseSchedule(schedule), nextFireAt ?? now, now);
  const verdict = admit(database, routine);
  const fireId = fireIdOf(id, due.slot);
  insertFire(storeConnection(database), {
    fireId,
    missed: due.missed,
    now,
    routineId: id,
    scheduledAt: due.slot,
    triggerKind: "cron",
    verdict,
  });
  moveToNextSlot(storeConnection(database), { id, now }, due);
  return launchOf(verdict, {
    fireId,
    ...(precheck === undefined ? {} : { precheck }),
    routineId: id,
    scheduledAt: due.slot,
    template,
  });
};

/** A manual run names its fire from the actor's command, so a retried run names the same fire. */
export const manualFireIdOf = (actorId: string, commandId: string): string =>
  `fire_${createHash("sha256").update(`manual|${actorId}|${commandId}`).digest("hex").slice(0, 32)}`;

/** The refusals of `judge`, as a manual run reports them. */
const requireOpenRoute = (
  database: DatabaseSync,
  template: RoutineTemplate,
): void => {
  const { agent, connectionId, homeSessionId } = routeOf(database, template);
  if (agent !== undefined && agent.state !== "active")
    throw agentDisabled(agent.id);
  if (agent !== undefined && lacksHomeSession(template, homeSessionId))
    throw homeSessionUnavailable(agent.id);
  requireActiveProject(database, template.projectId);
  const hold = findActiveHold(database, {
    connectionId,
    projectId: template.projectId,
  });
  if (hold !== undefined) throw heldError(hold);
  if (connectionDisabled(storeConnection(database), connectionId))
    throw makeNodeRuntimeError(
      "connection_disabled",
      `Connection ${connectionId ?? ""} is disabled; enable it to run the routine.`,
    );
};

/**
 * A run needs the revision the caller read. Where a cron fire would fail or
 * skip now, a manual run refuses and records nothing.
 */
export const requireRunnable = (
  database: DatabaseSync,
  routine: Routine,
  expectedRevision: string,
): void => {
  if (routine.revision !== expectedRevision)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The routine cannot run at that revision.",
    );
  if (routine.state !== "active")
    throw makeNodeRuntimeError(
      "routine_not_active",
      `Routine ${routine.id} is ${routine.state}; only an active routine runs.`,
    );
  requireOpenRoute(database, routine.template);
  if (previousFireUnsettled(storeConnection(database), routine.id))
    throw makeNodeRuntimeError(
      "routine_busy",
      `Routine ${routine.id}'s previous fire has not settled; run it again after it does.`,
      true,
    );
};

/** What asked for a fire outside the schedule: a person's run or a signed call. */
export type RequestedFireKind = "manual" | "webhook";

/**
 * Records a requested fire of an active routine as launching, inside the
 * caller's transaction, under the verdict a cron fire would get now. The
 * scheduler's next tick claims and launches it.
 */
export const recordRequestedFire = (
  database: DatabaseSync,
  input: {
    readonly expectedRevision: string;
    readonly fireId: string;
    readonly kind: RequestedFireKind;
    readonly now: string;
    readonly routine: Routine;
  },
): RoutineFire => {
  const { expectedRevision, fireId, kind, now, routine } = input;
  requireRunnable(database, routine, expectedRevision);
  storeConnection(database)
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, trigger_kind, scheduled_at,
         outcome, recorded_at, updated_at)
       VALUES (?, ?, ?, ?, 'launching', ?, ?)`,
    )
    .run(fireId, routine.id, kind, now, now, now);
  return fireFromRow(
    storeConnection(database)
      .prepare(`${FIRE_SELECT} WHERE f.fire_id = ?`)
      .get(fireId),
  );
};

/** A routine whose claim failed, with the error code; the rest of its batch still claimed. */
export type ClaimFailure = {
  readonly code: string;
  readonly routineId: string;
};

/** What one claim batch recorded: the fires to launch, and the routines it could not claim. */
export type DueClaims = {
  readonly claimed: readonly ClaimedFire[];
  readonly failed: readonly ClaimFailure[];
};

/** One routine's claim in a savepoint, so a failure undoes that routine's writes and no other. */
const claimIsolated = (
  store: StoreConnection,
  routineId: string,
  claim: () => readonly ClaimedFire[],
): DueClaims => {
  store.exec("SAVEPOINT claim_routine");
  try {
    const claimed = claim();
    store.exec("RELEASE claim_routine");
    return { claimed, failed: [] };
  } catch (error) {
    store.exec("ROLLBACK TO claim_routine");
    store.exec("RELEASE claim_routine");
    const { code } = asNodeRuntimeError(
      error,
      "storage_failed",
      "The routine could not be claimed.",
    );
    return { claimed: [], failed: [{ code, routineId }] };
  }
};

const mergeClaims = (left: DueClaims, right: DueClaims): DueClaims => ({
  claimed: [...left.claimed, ...right.claimed],
  failed: [...left.failed, ...right.failed],
});

const decodeUnclaimed = Schema.decodeUnknownSync(
  Schema.Struct({
    fireId: Schema.String,
    routineId: Schema.String,
    scheduledAt: Schema.String,
  }),
);

/**
 * Claims one requested fire, judged again now as a cron claim is: a routine
 * paused or disabled since the request, a hold or a disabled Connection fails
 * it instead of launching it. The fire is itself the unsettled one, so no
 * overlap.
 */
const claimRequested = (
  database: DatabaseSync,
  fire: ReturnType<typeof decodeUnclaimed>,
  now: string,
): readonly ClaimedFire[] => {
  const routine = readRoutine(storeConnection(database), fire.routineId);
  const { blocker: reason, homeSessionId }: Judgement =
    routine.state === "active"
      ? judge(database, routine.template)
      : { blocker: "routine_not_active" };
  storeConnection(database)
    .prepare(
      `UPDATE routine_fires SET claimed_at = ?, outcome = ?,
         reason = NULLIF(?, ''), updated_at = ? WHERE fire_id = ?`,
    )
    .run(
      now,
      reason === undefined ? "launching" : "failed",
      reason ?? "",
      now,
      fire.fireId,
    );
  return reason === undefined
    ? [{ ...fire, homeSessionId, template: routine.template }]
    : [];
};

/**
 * A routine of an archived Project leaves slots in place, skips events and
 * runs no precheck. Its due slot, its newest event and a run a
 * person requested before the archive wait, and the first tick after a
 * restore claims them as it claims a Node's missed slots: one fire that
 * folds in the slots it missed.
 */
const ARCHIVED_PROJECTS_SQL =
  "SELECT project_id FROM projects WHERE archived_at IS NOT NULL";
const OPEN_PROJECT_SQL = `project_id NOT IN (${ARCHIVED_PROJECTS_SQL})`;

/**
 * The oldest event an active event routine has not judged yet, or nothing. A
 * prune keeps it and every later event, so a match that waits on the
 * previous fire still fires. A routine in an archived Project holds nothing
 * back: after a restore it judges the events that remain.
 */
export const oldestUnjudgedEvent = (
  database: DatabaseSync,
): bigint | undefined => {
  const statement = database.prepare(
    `SELECT MIN(event_cursor) AS cursor FROM routines
     WHERE state = 'active' AND event_kind IS NOT NULL AND ${OPEN_PROJECT_SQL}`,
  );
  statement.setReadBigInts(true);
  const cursor = statement.get()?.cursor;
  return typeof cursor === "bigint" ? cursor + 1n : undefined;
};

/** Claims the oldest requested fires no tick has claimed yet, at most `limit`, each in its savepoint. */
const claimRequestedFires = (
  database: DatabaseSync,
  now: string,
  limit: number,
): DueClaims =>
  storeConnection(database)
    .prepare(
      `SELECT fire_id AS fireId, routine_id AS routineId,
         scheduled_at AS scheduledAt FROM routine_fires
       WHERE trigger_kind IN ('manual', 'webhook') AND claimed_at IS NULL
         AND routine_id NOT IN (SELECT routine_id FROM routines
           WHERE project_id IN (${ARCHIVED_PROJECTS_SQL}))
       ORDER BY sequence LIMIT ?`,
    )
    .all(limit)
    .map((row) => decodeUnclaimed(row))
    .map((fire) =>
      claimIsolated(storeConnection(database), fire.routineId, () =>
        claimRequested(database, fire, now),
      ),
    )
    .reduce(mergeClaims, { claimed: [], failed: [] });

/** Claims the routines due at `now`, the oldest first, at most `limit`, each in its savepoint. */
const claimDueRoutines = (
  database: DatabaseSync,
  now: string,
  limit: number,
): DueClaims =>
  storeConnection(database)
    .prepare(
      `${ROUTINE_ROW_SELECT} WHERE state = 'active' AND next_fire_at <= ?
       AND ${OPEN_PROJECT_SQL}
     ORDER BY next_fire_at, sequence LIMIT ?`,
    )
    .all(now, limit)
    .map(routineFromRow)
    .map((routine) =>
      claimIsolated(storeConnection(database), routine.id, () =>
        claimOne(database, routine, now),
      ),
    )
    .reduce(mergeClaims, { claimed: [], failed: [] });

const decodeEventRoutine = Schema.decodeUnknownSync(
  Schema.Struct({
    cursor: Schema.BigInt,
    kind: Schema.String,
    routineId: Schema.String,
  }),
);

type EventRoutine = ReturnType<typeof decodeEventRoutine>;

/** The newest event an event routine reads, and the count of events it reads in all. */
type EventMatch = {
  readonly eventId: string;
  readonly matched: number;
  readonly recordedAt: string;
};

/** A Session a routine's own fire created, whose events never fire that routine. */
const isOwnSession = (
  store: StoreConnection,
  routineId: string,
  sessionId: string,
): boolean =>
  store
    .prepare(
      "SELECT 1 FROM routine_fires WHERE routine_id = ? AND session_id = ?",
    )
    .get(routineId, sessionId) !== undefined;

/**
 * Whether the event concerns a Session one of the routine's own fires created,
 * as its subject or as the Session its payload names. An approval, an
 * interaction or an execution event has another subject and carries the
 * Session in its payload.
 */
const concernsOwnSession = (
  store: StoreConnection,
  routineId: string,
  event: KindEvent,
): boolean =>
  isOwnSession(store, routineId, event.subjectId) ||
  (event.payloadSessionId !== "" &&
    isOwnSession(store, routineId, event.payloadSessionId));

/**
 * The events of the routine's kind after its cursor, up to `head`, newest
 * first. An event that concerns a Session one of the routine's own fires
 * created never counts, so a routine cannot start itself.
 */
const newestMatch = (
  database: DatabaseSync,
  { cursor, kind, routineId }: EventRoutine,
  head: bigint,
): EventMatch | undefined => {
  const matches = listKindEventsBetween(database, {
    after: cursor,
    kind,
    upTo: head,
  }).filter(
    (event) => !concernsOwnSession(storeConnection(database), routineId, event),
  );
  const [newest] = matches;
  return newest === undefined
    ? undefined
    : {
        eventId: newest.eventId,
        matched: matches.length,
        recordedAt: newest.recordedAt,
      };
};

/** Records the event fire under the verdict a cron fire would get now, which is never an overlap: the caller found the previous fire settled. */
const recordEventFire = (
  database: DatabaseSync,
  routine: Routine,
  read: { readonly match: EventMatch; readonly now: string },
): readonly ClaimedFire[] => {
  const { match, now } = read;
  const verdict = admit(database, routine);
  const fireId = eventFireIdOf(routine.id, match.eventId);
  insertFire(storeConnection(database), {
    eventId: match.eventId,
    fireId,
    ...(match.matched > 1 ? { missed: match.matched - 1 } : {}),
    now,
    routineId: routine.id,
    scheduledAt: match.recordedAt,
    triggerKind: "event",
    verdict,
  });
  return launchOf(verdict, {
    fireId,
    routineId: routine.id,
    scheduledAt: match.recordedAt,
    template: routine.template,
  });
};

/**
 * Reads an event routine up to the journal's `head`: one fire for the newest
 * matching event, which folds the earlier ones in. The cursor moves to `head`
 * in the same transaction, with or without a match, so no event fires twice
 * and the next read starts where this one ended. While the previous fire
 * still launches or its turn still runs, the routine records nothing and keeps
 * its cursor: the events wait and fold into the next fire once that one ends.
 */
const claimEvent = (
  database: DatabaseSync,
  target: EventRoutine,
  read: { readonly head: bigint; readonly now: string },
): readonly ClaimedFire[] => {
  const routine = readRoutine(storeConnection(database), target.routineId);
  if (previousFireUnsettled(storeConnection(database), routine.id)) return [];
  const match = newestMatch(database, target, read.head);
  storeConnection(database)
    .prepare("UPDATE routines SET event_cursor = ? WHERE routine_id = ?")
    .run(read.head, routine.id);
  return match === undefined
    ? []
    : recordEventFire(database, routine, { match, now: read.now });
};

/**
 * Claims the active event routines the journal has moved past, oldest first,
 * each in its savepoint, until `limit` fires wait to launch. A routine left
 * unread, or one whose previous fire has not settled, keeps its cursor, and a
 * later tick reads it.
 */
const claimEventRoutines = (
  database: DatabaseSync,
  now: string,
  limit: number,
): DueClaims => {
  const head = journalHead(database);
  return storeConnection(database)
    .prepare(
      `SELECT routine_id AS routineId, event_kind AS kind, event_cursor AS cursor
     FROM routines WHERE state = 'active' AND event_kind IS NOT NULL
       AND event_cursor < ? AND ${OPEN_PROJECT_SQL} ORDER BY sequence`,
    )
    .all(head)
    .map((row) => decodeEventRoutine(row))
    .reduce<DueClaims>(
      (claims, target) =>
        claims.claimed.length >= limit
          ? claims
          : mergeClaims(
              claims,
              claimIsolated(storeConnection(database), target.routineId, () =>
                claimEvent(database, target, { head, now }),
              ),
            ),
      { claimed: [], failed: [] },
    );
};

/**
 * Claims the fires due at `now`: the due cron routines, the oldest first, at
 * most `limit`, then event routines with an event to read, then requested
 * fires with the rest of `limit`. The claim judges a due slot or an event
 * first, so a waiting manual or webhook fire makes a due slot skip as an
 * overlap and makes an event routine wait without recording a fire.
 */
export const claimDueFires = (
  database: DatabaseSync,
  now: string,
  limit: number,
): DueClaims => {
  const store = storeConnection(database);
  store.exec("BEGIN IMMEDIATE");
  try {
    const due = claimDueRoutines(database, now, limit);
    const scheduled = mergeClaims(
      due,
      claimEventRoutines(database, now, limit - due.claimed.length),
    );
    const claims = mergeClaims(
      scheduled,
      claimRequestedFires(database, now, limit - scheduled.claimed.length),
    );
    store.exec("COMMIT");
    return claims;
  } catch (error) {
    store.exec("ROLLBACK");
    throw error;
  }
};

const requireLaunching = (changes: bigint | number): void => {
  if (changes !== 1 && changes !== 1n)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The routine fire is no longer launching.",
    );
};

/** Links the fire to the Session it created before that Session starts. */
export const attachFireSession = (
  store: StoreConnection,
  input: { readonly fireId: string; readonly sessionId: string },
  now: string,
): void => {
  requireLaunching(
    store
      .prepare(
        `UPDATE routine_fires SET session_id = ?, updated_at = ?
         WHERE fire_id = ? AND outcome = 'launching'`,
      )
      .run(input.sessionId, now, input.fireId).changes,
  );
};

export const settleFire = (
  store: StoreConnection,
  input: {
    readonly fireId: string;
    readonly now: string;
    readonly settlement: FireSettlement;
  },
): void => {
  const { fireId, now, settlement } = input;
  const started = settlement.outcome === "started";
  requireLaunching(
    store
      .prepare(
        `UPDATE routine_fires SET outcome = ?, reason = NULLIF(?, ''),
           session_id = COALESCE(NULLIF(?, ''), session_id),
           turn_id = NULLIF(?, ''), updated_at = ?
         WHERE fire_id = ? AND outcome = 'launching'`,
      )
      .run(
        settlement.outcome,
        started ? "" : settlement.reason,
        started ? settlement.sessionId : "",
        started ? settlement.turnId : "",
        now,
        fireId,
      ).changes,
  );
};

/** A fire whose Session still holds a runtime slot after its work settled, with the Session revision the query saw. */
export type FinishedFireSession = {
  readonly fireId: string;
  readonly projectId: string;
  readonly revision: string;
  readonly routineId: string;
  readonly sessionId: string;
};

const decodeFinished = Schema.decodeUnknownSync(
  Schema.Struct({
    fireId: Schema.String,
    projectId: Schema.String,
    revision: Schema.String,
    routineId: Schema.String,
    sessionId: Schema.String,
  }),
);

const LIVE_SESSION = `f.session_id IN (SELECT session_id FROM sessions
  WHERE state IN ('recovering', 'running', 'starting'))`;

/**
 * The live Sessions of settled fires with no turn in flight. A Session that
 * holds a turn the fire did not start, its first or a resume of it, belongs to
 * a person now, so it stays. A routine that continues never appears: its
 * Session is its Agent's home and outlives every fire. Each carries the Session
 * revision of this read, the stop's compare-and-set, and the Project of the
 * Session's own Workspace: a routine that moved since still stops the Session
 * in the Project its fire ran in.
 */
export const finishedFireSessions = (
  store: StoreConnection,
  limit: number,
): readonly FinishedFireSession[] =>
  store
    .prepare(
      `${fireTurns(LIVE_SESSION)}
       SELECT f.fire_id AS fireId, f.session_id AS sessionId,
         f.routine_id AS routineId, w.project_id AS projectId,
         CAST(s.revision AS TEXT) AS revision
       FROM sessions s JOIN routine_fires f ON f.session_id = s.session_id
         JOIN routines r ON r.routine_id = f.routine_id
         JOIN workspaces w ON w.workspace_id = s.workspace_id
       WHERE ${LIVE_SESSION}
         AND f.outcome IN ('failed', 'started')
         AND r.mode = 'new'
         AND NOT EXISTS (
           SELECT 1 FROM session_turns t WHERE t.session_id = s.session_id
             AND (t.state IN ('dispatching', 'queued', 'running')
               OR t.turn_id NOT IN (SELECT turn_id FROM fire_turns c
                 WHERE c.fire_id = f.fire_id)))
       ORDER BY f.sequence LIMIT ?3`,
    )
    .all(...FIRE_TURN_PARAMETERS, limit)
    .map((row) => decodeFinished(row));

/**
 * The actor of a routine's scheduler: it records every receipt of the work it
 * does for that routine, and recovery trusts no other actor with a fire.
 */
export const routineActorId = ({
  routineId,
}: {
  readonly routineId: string;
}): string => nodeAutomationActorId("routine-scheduler", routineId);

const decodeSent = Schema.decodeUnknownSync(
  Schema.Struct({
    actorId: Schema.String,
    fireId: Schema.String,
    routineId: Schema.String,
    turnId: Schema.String,
  }),
);

/**
 * The first turn each launching fire's own scheduler sent. The command id
 * alone proves nothing, since a person can send it too: the turn must live in
 * the Session the fire attached, and its receipt must be a `turn.send` by the
 * routine's scheduler actor.
 */
const sentFirstTurns = (store: StoreConnection) =>
  store
    .prepare(
      `SELECT f.fire_id AS fireId, f.routine_id AS routineId,
         t.turn_id AS turnId, c.actor_id AS actorId
       FROM routine_fires f
         JOIN session_turns t
           ON t.command_id = f.fire_id || '.send' AND t.session_id = f.session_id
         JOIN command_receipts c
           ON c.command_id = t.command_id AND c.method = 'turn.send'
       WHERE f.outcome = 'launching'`,
    )
    .all()
    .map((row) => decodeSent(row))
    .filter((sent) => sent.actorId === routineActorId(sent));

/**
 * A launch cannot outlive its process. The first turn's command id is the
 * fire's id plus `.send`, so a launching fire whose own scheduler sent that
 * turn to its attached Session resumes as started with it. Any other launching
 * fire at start is unknown; the count is those. A requested fire no tick claimed
 * never launched, so it waits for the next claim.
 */
export const failStaleLaunches = (
  store: StoreConnection,
  now: string,
): number => {
  const resume = store.prepare(
    `UPDATE routine_fires SET outcome = 'started', turn_id = ?, updated_at = ?
     WHERE fire_id = ? AND outcome = 'launching'`,
  );
  sentFirstTurns(store).map(({ fireId, turnId }) =>
    resume.run(turnId, now, fireId),
  );
  return Number(
    store
      .prepare(
        `UPDATE routine_fires SET outcome = 'failed', reason = 'outcome_unknown',
           updated_at = ? WHERE outcome = 'launching'
           AND (trigger_kind IN ('cron', 'event') OR claimed_at IS NOT NULL)`,
      )
      .run(now).changes,
  );
};

/** The checkout a fire's precheck runs in, with the identity the contained runner checks. */
export type PrecheckWorkspace = {
  readonly gitCommonDevice: bigint;
  readonly gitCommonDirectory: string;
  readonly gitCommonInode: bigint;
  readonly rootDevice: bigint;
  readonly rootInode: bigint;
  readonly rootPath: string;
  readonly workspaceId: string;
};

const decodePrecheckWorkspace = Schema.decodeUnknownSync(
  Schema.Struct({
    gitCommonDevice: Schema.String,
    gitCommonDirectory: Schema.String,
    gitCommonInode: Schema.String,
    rootDevice: Schema.String,
    rootInode: Schema.String,
    rootPath: Schema.String,
    workspaceId: Schema.String,
  }),
);

const precheckWorkspaceSelect = `SELECT workspace.workspace_id AS workspaceId,
        COALESCE(worktree.root_path, repository.root_path) AS rootPath,
        COALESCE(worktree.root_device, repository.root_device) AS rootDevice,
        COALESCE(worktree.root_inode, repository.root_inode) AS rootInode,
        COALESCE(worktree.git_common_directory,
          repository.git_common_directory) AS gitCommonDirectory,
        COALESCE(worktree.git_common_device,
          repository.git_common_device) AS gitCommonDevice,
        COALESCE(worktree.git_common_inode,
          repository.git_common_inode) AS gitCommonInode
       FROM workspaces workspace
       JOIN workspace_checkouts checkout
         ON checkout.workspace_id = workspace.workspace_id
        AND checkout.role = 'primary' AND checkout.state = 'ready'
       JOIN repositories repository
         ON repository.repository_id = checkout.repository_id
       LEFT JOIN execution_worktree_identities worktree
         ON worktree.checkout_id = checkout.checkout_id
        AND worktree.lifecycle_state = 'ready'
       WHERE workspace.project_id = ? AND workspace.state = 'ready'
       ORDER BY workspace.kind = 'local-main' DESC, workspace.name
       LIMIT 1`;

/**
 * Where a routine's precheck runs: the primary checkout of the Project's ready
 * Workspace a fire would choose, its `local-main` first, then the rest by
 * name. A worktree Workspace runs in its own root, whose identity a ready
 * worktree record holds.
 */
export const readPrecheckWorkspace = (
  database: DatabaseSync,
  projectId: string,
): PrecheckWorkspace => {
  requireActiveProject(database, projectId);
  const row = storeConnection(database)
    .prepare(precheckWorkspaceSelect)
    .get(projectId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      `Project ${projectId} has no ready Workspace to run the routine precheck in.`,
    );
  const value = decodePrecheckWorkspace(row);
  return {
    gitCommonDevice: BigInt(value.gitCommonDevice),
    gitCommonDirectory: value.gitCommonDirectory,
    gitCommonInode: BigInt(value.gitCommonInode),
    rootDevice: BigInt(value.rootDevice),
    rootInode: BigInt(value.rootInode),
    rootPath: value.rootPath,
    workspaceId: value.workspaceId,
  };
};
