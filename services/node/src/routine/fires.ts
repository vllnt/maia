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

import { readAgent } from "../agents/record/index.js";
import { findActiveHold, heldError } from "../hold/index.js";
import { nodeAutomationActorId } from "../node-automation/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../runtime/errors/index.js";

import {
  agentDisabled,
  homeSessionOf,
  homeSessionUnavailable,
  lacksHomeSession,
} from "./home-session/index.js";
import { readRoutine, ROUTINE_ROW_SELECT, routineFromRow } from "./record.js";
import { type DueSlot, dueSlot, parseSchedule } from "./schedule.js";

type FireReason = NonNullable<RoutineFire["reason"]>;

/**
 * A fire the Node claimed and still has to launch. A fire of a routine that
 * continues carries the home Session its claim found, which the launch sends to.
 */
export type ClaimedFire = {
  readonly fireId: string;
  readonly homeSessionId?: string;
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
const FIRE_SELECT = `SELECT f.fire_id AS id, f.missed, f.outcome, f.reason,
  f.recorded_at AS recordedAt, f.routine_id AS routineId,
  f.scheduled_at AS scheduledAt, f.session_id AS sessionId,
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
  | { readonly homeSessionId?: string; readonly outcome: "launching" }
  | { readonly outcome: "failed" | "skipped"; readonly reason: FireReason };

/** What the route allows now: the reason a fire fails, or, for a routine that continues, its home Session. */
export type Judgement = {
  readonly blocker?: Exclude<FireReason, "overlap">;
  readonly homeSessionId?: string;
};

/**
 * What a fire's Session binds now. An Agent names its Connection in its
 * current revision, so the template's own route never applies to it. A routine
 * that continues sends to the Agent's home Session instead.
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
    homeSessionId:
      agent === undefined || template.mode !== "continue"
        ? undefined
        : homeSessionOf(database, agent),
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
  return connectionDisabled(database, connectionId)
    ? { blocker: "connection_disabled" }
    : { homeSessionId };
};

/**
 * Judges a claimed fire again at launch, as its claim did. A launch can wait
 * for minutes, so a fire whose Agent a person disables meanwhile, or whose home
 * Session the Agent stops naming, fails instead of sending its turn there.
 */
export const judgeClaimedFire = (
  database: DatabaseSync,
  { homeSessionId, template }: ClaimedFire,
): Judgement => {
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
  if (previousFireUnsettled(database, routine.id))
    return { outcome: "skipped", reason: "overlap" };
  return { homeSessionId, outcome: "launching" };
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
    ? [
        {
          fireId,
          homeSessionId: verdict.homeSessionId,
          routineId: id,
          scheduledAt: due.slot,
          template,
        },
      ]
    : [];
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
  const hold = findActiveHold(database, {
    connectionId,
    projectId: template.projectId,
  });
  if (hold !== undefined) throw heldError(hold);
  if (connectionDisabled(database, connectionId))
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
  if (previousFireUnsettled(database, routine.id))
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
  database
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, trigger_kind, scheduled_at,
         outcome, recorded_at, updated_at)
       VALUES (?, ?, ?, ?, 'launching', ?, ?)`,
    )
    .run(fireId, routine.id, kind, now, now, now);
  return fireFromRow(
    statement(database, `${FIRE_SELECT} WHERE f.fire_id = ?`).get(fireId),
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
  database: DatabaseSync,
  routineId: string,
  claim: () => readonly ClaimedFire[],
): DueClaims => {
  database.exec("SAVEPOINT claim_routine");
  try {
    const claimed = claim();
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
  const routine = readRoutine(database, fire.routineId);
  const { blocker: reason, homeSessionId }: Judgement =
    routine.state === "active"
      ? judge(database, routine.template)
      : { blocker: "routine_not_active" };
  database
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

/** Claims the oldest requested fires no tick has claimed yet, at most `limit`, each in its savepoint. */
const claimRequestedFires = (
  database: DatabaseSync,
  now: string,
  limit: number,
): DueClaims =>
  database
    .prepare(
      `SELECT fire_id AS fireId, routine_id AS routineId,
         scheduled_at AS scheduledAt FROM routine_fires
       WHERE trigger_kind <> 'cron' AND claimed_at IS NULL
       ORDER BY sequence LIMIT ?`,
    )
    .all(limit)
    .map((row) => decodeUnclaimed(row))
    .map((fire) =>
      claimIsolated(database, fire.routineId, () =>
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
  statement(
    database,
    `${ROUTINE_ROW_SELECT} WHERE state = 'active' AND next_fire_at <= ?
     ORDER BY next_fire_at, sequence LIMIT ?`,
  )
    .all(now, limit)
    .map(routineFromRow)
    .map((routine) =>
      claimIsolated(database, routine.id, () =>
        claimOne(database, routine, now),
      ),
    )
    .reduce(mergeClaims, { claimed: [], failed: [] });

/**
 * Claims the fires due at `now`, the oldest first, at most `limit` routines,
 * then requested fires with the rest of `limit`. The claim judges a due slot
 * first, so a waiting manual or webhook fire makes it skip as an overlap.
 */
export const claimDueFires = (
  database: DatabaseSync,
  now: string,
  limit: number,
): DueClaims => {
  database.exec("BEGIN IMMEDIATE");
  try {
    const due = claimDueRoutines(database, now, limit);
    const claims = mergeClaims(
      due,
      claimRequestedFires(database, now, limit - due.claimed.length),
    );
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
 * A routine that continues never appears: its Session is its Agent's home and
 * outlives every fire. Each carries the Session revision of this read, the
 * stop's compare-and-set.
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
         AND r.mode = 'new'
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
 * fire at start is unknown; the count is those. A requested fire no tick claimed
 * never launched, so it waits for the next claim.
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
           updated_at = ? WHERE outcome = 'launching'
           AND (trigger_kind = 'cron' OR claimed_at IS NOT NULL)`,
      )
      .run(now).changes,
  );
};
