import { createHash } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  protocolErrorCodeSchema,
  type Routine,
  type RoutineFire,
  routineFireSchema,
  type RoutineTemplate,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { findActiveHold } from "../hold/index.js";
import { nodeAutomationActorId } from "../node-automation/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../runtime/errors/index.js";

import { ROUTINE_ROW_SELECT, routineFromRow } from "./record.js";
import { type DueSlot, dueSlot, parseSchedule } from "./schedule.js";

type FireReason = NonNullable<RoutineFire["reason"]>;

/** A fire the Node claimed and still has to launch. */
export type ClaimedFire = {
  readonly fireId: string;
  readonly routineId: string;
  readonly scheduledAt: string;
  readonly template: RoutineTemplate;
};

export type FireSettlement =
  | {
      readonly outcome: "failed";
      readonly reason: Exclude<FireReason, "overlap">;
    }
  | {
      readonly outcome: "started";
      readonly sessionId: string;
      readonly turnId: string;
    };

const statement = (database: DatabaseSync, sql: string): StatementSync => {
  const value = database.prepare(sql);
  value.setReadBigInts(true);
  return value;
};

const nullable = Schema.NullOr(Schema.String);
const decodeFireRow = Schema.decodeUnknownSync(
  Schema.Struct({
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
    sessionId: nullable,
    turnId: nullable,
    turnState: nullable,
  }),
);

const FIRE_SELECT = `SELECT f.fire_id AS id, f.missed, f.outcome, f.reason,
  f.recorded_at AS recordedAt, f.routine_id AS routineId,
  f.scheduled_at AS scheduledAt, f.session_id AS sessionId, f.turn_id AS turnId,
  t.state AS turnState, t.failure_reason AS failureReason,
  t.failure_code AS failureCode, t.failure_message AS failureMessage
  FROM routine_fires f LEFT JOIN session_turns t ON t.turn_id = f.turn_id`;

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
    ...present("turnId", value.turnId),
    ...present("turnState", value.turnState),
  });
};

/** The routine's newest fires first, at most `limit`. */
export const recentFires = (
  database: DatabaseSync,
  routineId: string,
  limit: number,
): readonly RoutineFire[] =>
  statement(
    database,
    `${FIRE_SELECT} WHERE f.routine_id = ? ORDER BY f.sequence DESC LIMIT ?`,
  )
    .all(routineId, limit)
    .map(fireFromRow);

const UNSETTLED_TURN_STATES = new Set(["dispatching", "queued", "running"]);

/** The newest started or launching fire decides: its turn must have settled. */
const previousFireUnsettled = (
  database: DatabaseSync,
  routineId: string,
): boolean => {
  const row = statement(
    database,
    `${FIRE_SELECT} WHERE f.routine_id = ? AND f.outcome IN ('launching', 'started')
     ORDER BY f.sequence DESC LIMIT 1`,
  ).get(routineId);
  if (row === undefined) return false;
  const fire = fireFromRow(row);
  return (
    fire.outcome === "launching" ||
    (fire.turnState !== undefined && UNSETTLED_TURN_STATES.has(fire.turnState))
  );
};

const connectionDisabled = (
  database: DatabaseSync,
  connectionId: string | undefined,
): boolean =>
  connectionId !== undefined &&
  database
    .prepare(
      "SELECT 1 FROM connections WHERE connection_id = ? AND state = 'disabled'",
    )
    .get(connectionId) !== undefined;

type Verdict =
  | { readonly outcome: "failed" | "skipped"; readonly reason: FireReason }
  | { readonly outcome: "launching" };

/** Holds and a disabled Connection fail the fire; an unsettled previous fire skips it. */
const admit = (database: DatabaseSync, routine: Routine): Verdict => {
  const { id, template } = routine;
  const { connectionId, projectId } = template;
  if (findActiveHold(database, { connectionId, projectId }) !== undefined)
    return { outcome: "failed", reason: "held" };
  if (connectionDisabled(database, connectionId))
    return { outcome: "failed", reason: "connection_disabled" };
  if (previousFireUnsettled(database, id))
    return { outcome: "skipped", reason: "overlap" };
  return { outcome: "launching" };
};

/** A slot names its fire, so a repeated claim cannot invent a second one. */
const fireIdOf = (routineId: string, scheduledAt: string): string =>
  `fire_${createHash("sha256").update(`${routineId}|${scheduledAt}`).digest("hex").slice(0, 32)}`;

type NewFire = {
  readonly due: DueSlot;
  readonly fireId: string;
  readonly now: string;
  readonly routineId: string;
  readonly verdict: Verdict;
};

/** An empty string and a zero stand for an absent column, which `NULLIF` stores as NULL. */
const insertFire = (database: DatabaseSync, fire: NewFire): void => {
  const { due, fireId, now, routineId, verdict } = fire;
  database
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, scheduled_at, missed,
         outcome, reason, recorded_at, updated_at)
       VALUES (?, ?, ?, NULLIF(?, 0), ?, NULLIF(?, ''), ?, ?)`,
    )
    .run(
      fireId,
      routineId,
      due.slot,
      BigInt(due.missed ?? 0),
      verdict.outcome,
      "reason" in verdict ? verdict.reason : "",
      now,
      now,
    );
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
  const { id, nextFireAt, schedule, template } = routine;
  const due = dueSlot(parseSchedule(schedule), nextFireAt ?? now, now);
  const verdict = admit(database, routine);
  const fireId = fireIdOf(id, due.slot);
  insertFire(database, { due, fireId, now, routineId: id, verdict });
  database
    .prepare("UPDATE routines SET next_fire_at = ? WHERE routine_id = ?")
    .run(due.next, id);
  return verdict.outcome === "launching"
    ? [{ fireId, routineId: id, scheduledAt: due.slot, template }]
    : [];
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
  database: DatabaseSync,
  routine: Routine,
  now: string,
): DueClaims => {
  database.exec("SAVEPOINT claim_routine");
  try {
    const claimed = claimOne(database, routine, now);
    database.exec("RELEASE claim_routine");
    return { claimed, failed: [] };
  } catch (error) {
    database.exec("ROLLBACK TO claim_routine");
    database.exec("RELEASE claim_routine");
    const { code } = asNodeRuntimeError(
      error,
      "storage_failed",
      "The routine could not be claimed.",
    );
    return { claimed: [], failed: [{ code, routineId: routine.id }] };
  }
};

const mergeClaims = (left: DueClaims, right: DueClaims): DueClaims => ({
  claimed: [...left.claimed, ...right.claimed],
  failed: [...left.failed, ...right.failed],
});

/** Claims the fires due at `now`, the oldest first, at most `limit` routines. */
export const claimDueFires = (
  database: DatabaseSync,
  now: string,
  limit: number,
): DueClaims => {
  database.exec("BEGIN IMMEDIATE");
  try {
    const claims = statement(
      database,
      `${ROUTINE_ROW_SELECT} WHERE state = 'active' AND next_fire_at <= ?
       ORDER BY next_fire_at, sequence LIMIT ?`,
    )
      .all(now, limit)
      .map(routineFromRow)
      .map((routine) => claimIsolated(database, routine, now))
      .reduce(mergeClaims, { claimed: [], failed: [] });
    database.exec("COMMIT");
    return claims;
  } catch (error) {
    database.exec("ROLLBACK");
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
  database: DatabaseSync,
  input: { readonly fireId: string; readonly sessionId: string },
  now: string,
): void => {
  requireLaunching(
    database
      .prepare(
        `UPDATE routine_fires SET session_id = ?, updated_at = ?
         WHERE fire_id = ? AND outcome = 'launching'`,
      )
      .run(input.sessionId, now, input.fireId).changes,
  );
};

export const settleFire = (
  database: DatabaseSync,
  input: {
    readonly fireId: string;
    readonly now: string;
    readonly settlement: FireSettlement;
  },
): void => {
  const { fireId, now, settlement } = input;
  const started = settlement.outcome === "started";
  requireLaunching(
    database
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

/**
 * The live Sessions of settled fires with no turn in flight. A Session that
 * holds a turn other than its fire's own belongs to a person now, so it stays.
 * Each carries the Session revision of this read, the stop's compare-and-set.
 */
export const finishedFireSessions = (
  database: DatabaseSync,
  limit: number,
): readonly FinishedFireSession[] =>
  database
    .prepare(
      `SELECT f.fire_id AS fireId, f.session_id AS sessionId,
         f.routine_id AS routineId, r.project_id AS projectId,
         CAST(s.revision AS TEXT) AS revision
       FROM sessions s JOIN routine_fires f ON f.session_id = s.session_id
         JOIN routines r ON r.routine_id = f.routine_id
       WHERE s.state IN ('recovering', 'running', 'starting')
         AND f.outcome IN ('failed', 'started')
         AND NOT EXISTS (
           SELECT 1 FROM session_turns t WHERE t.session_id = s.session_id
             AND (t.state IN ('dispatching', 'queued', 'running')
               OR t.turn_id IS NOT f.turn_id))
       ORDER BY f.sequence LIMIT ?`,
    )
    .all(limit)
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
const sentFirstTurns = (database: DatabaseSync) =>
  database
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
 * fire at start is unknown; the count is those.
 */
export const failStaleLaunches = (
  database: DatabaseSync,
  now: string,
): number => {
  const resume = database.prepare(
    `UPDATE routine_fires SET outcome = 'started', turn_id = ?, updated_at = ?
     WHERE fire_id = ? AND outcome = 'launching'`,
  );
  sentFirstTurns(database).map(({ fireId, turnId }) =>
    resume.run(turnId, now, fireId),
  );
  return Number(
    database
      .prepare(
        `UPDATE routine_fires SET outcome = 'failed', reason = 'outcome_unknown',
           updated_at = ? WHERE outcome = 'launching'`,
      )
      .run(now).changes,
  );
};
