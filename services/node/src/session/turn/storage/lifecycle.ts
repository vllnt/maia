import { createHash } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import {
  connectionModelIdSchema,
  type FailureDetail,
  MAX_TURN_RESPONSE_BYTES,
  type Session,
  type SessionEvent,
  type Turn,
  type TurnTokenUsage,
} from "@maiaos/protocol";
import { Predicate, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type ProviderUsageLimit,
} from "../../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  appendFollowUpEventWithMutation,
} from "../../../storage/journal/index.js";
import { inImmediateTransaction } from "../../../storage/transaction/index.js";
import {
  markSessionActivity,
  reconcileSessionActivity,
  type TurnSignalChange,
} from "../../activity/index.js";
import {
  type ChildTurnSettledState,
  recordChildWake,
} from "../../parent-wake/storage/index.js";
import { sessionRuntimePolicy } from "../../runtime/index.js";
import {
  findSessionGrantRefusal,
  readSession,
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
} from "../../storage/record/index.js";
import { snapshotTurnTools } from "../../storage/tool-selection/index.js";
import { utf8Prefix } from "../../stream/index.js";
import {
  persistUsageLimit,
  prepareUsageLimit,
} from "../../usage-limit/index.js";

import { moveTurnToQueueFront } from "./queue-order.js";
import {
  decodeTurnRow,
  readTurn,
  readTurnRow,
  statementWithBigInts,
  type TurnRow,
  turnSelect,
} from "./record.js";

const TURN_FAILURE_SOURCE_STATES = [
  "queued",
  "dispatching",
  "running",
] as const;

export type TurnFailureReason =
  | "approval_required"
  | "output_limit_exceeded"
  | "protocol_invalid"
  | "repository_changed"
  | "runtime_exited"
  | "runtime_failed"
  | "turn_deadline_exceeded"
  | "turn_rejected";

export type TurnFailureState = "failed" | "outcome-unknown";

type PendingTurnFailureReason =
  "repository_changed" | "runtime_failed" | "turn_rejected";

type CompleteTurnInput = {
  /** The model that answered, as the runtime reported it. */
  readonly model?: string;
  /**
   * The vendor's running cost of its native session in US dollars after the
   * turn, when it reports one; the turn's own cost derives from it.
   */
  readonly reportedSessionCostUsd?: number;
  readonly responseText: string;
  readonly tokenUsage?: TurnTokenUsage;
  readonly turnId: string;
};

type CompletedTurnUpdate = {
  readonly input: CompleteTurnInput;
  readonly nextRevision: bigint;
  readonly nextSessionRevision: bigint;
  readonly recordedAt: string;
  readonly row: TurnRow;
  readonly tokenUsageJson: null | string;
};

type FailTurnInput = {
  readonly failure?: FailureDetail;
  readonly reason: TurnFailureReason;
  readonly state: TurnFailureState;
  readonly turnId: string;
  readonly usageLimit?: ProviderUsageLimit;
};

type FailedTurnUpdate = {
  readonly input: FailTurnInput;
  readonly nextRevision: bigint;
  readonly nextSessionRevision: bigint;
  readonly recordedAt: string;
  readonly row: TurnRow;
};

const requireSessionProjection = (database: DatabaseSync, row: TurnRow) => {
  const session = readSession(database, row.sessionId);
  if (BigInt(session.revision) < row.sessionRevision) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The turn revision is ahead of its session.",
    );
  }
  return session;
};

const requireChanged = (changes: bigint | number): void => {
  if (changes !== 1 && changes !== 1n) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The turn changed before its lifecycle event was persisted.",
      true,
    );
  }
};

const updateSessionRevision = (input: {
  readonly database: DatabaseSync;
  readonly expectedRevision: bigint;
  readonly nextRevision: bigint;
  readonly recordedAt: string;
  readonly row: TurnRow;
}): void => {
  const result = input.database
    .prepare(
      `UPDATE sessions SET revision = ?, updated_at = ?
       WHERE session_id = ? AND revision = ?`,
    )
    .run(
      input.nextRevision,
      input.recordedAt,
      input.row.sessionId,
      input.expectedRevision,
    );
  requireChanged(result.changes);
  markSessionActivity(input.database, input.row.sessionId, input.recordedAt);
};

type TurnEventMutation = {
  readonly eventPayload: Readonly<Record<string, unknown>>;
  readonly eventType: string;
  readonly mutateTurn: (input: {
    readonly nextRevision: bigint;
    readonly nextSessionRevision: bigint;
  }) => void;
  readonly recordedAt: string;
  readonly row: TurnRow;
  /** How the turn ended, when this event ends it; an opted-in parent owes a wake (SELF-3). */
  readonly settled?: ChildTurnSettledState;
};

const applyTurnEventMutation = (
  database: DatabaseSync,
  input: TurnEventMutation,
  revisions: {
    readonly nextRevision: bigint;
    readonly nextSessionRevision: bigint;
    readonly sessionRevision: bigint;
  },
): void => {
  input.mutateTurn(revisions);
  updateSessionRevision({
    database,
    expectedRevision: revisions.sessionRevision,
    nextRevision: revisions.nextSessionRevision,
    recordedAt: input.recordedAt,
    row: input.row,
  });
  if (input.settled !== undefined)
    recordChildWake(database, {
      childSessionId: input.row.sessionId,
      childTurnId: input.row.id,
      reason: "turn",
      recordedAt: input.recordedAt,
      state: input.settled,
    });
};

const nextTurnEventRevisions = (
  row: TurnRow,
  session: ReturnType<typeof requireSessionProjection>,
) => {
  const sessionRevision = BigInt(session.revision);
  return {
    nextRevision: advanceSignedSqliteInteger(row.revision),
    nextSessionRevision: advanceSignedSqliteInteger(sessionRevision),
    sessionRevision,
  };
};

const appendTurnEvent = (
  database: DatabaseSync,
  input: TurnEventMutation,
): Turn => {
  const session = requireSessionProjection(database, input.row);
  const revisions = nextTurnEventRevisions(input.row, session);
  appendFollowUpEventWithMutation({
    database,
    event: {
      aggregateId: input.row.sessionId,
      aggregateType: SESSION_AGGREGATE_TYPE,
      commandId: input.row.commandId,
      eventPayloadJson: JSON.stringify({
        ...sessionRuntimeProfile(session),
        ...input.eventPayload,
      }),
      eventType: input.eventType,
      expectedRevision: revisions.sessionRevision,
    },
    mutate: () => {
      applyTurnEventMutation(database, input, revisions);
    },
    recordedAt: input.recordedAt,
  });
  return readTurn(database, input.row.id);
};

const requireState = (
  database: DatabaseSync,
  turnId: string,
  states: readonly string[],
): TurnRow => {
  const row = readTurnRow(database, turnId);
  if (!states.includes(row.state)) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The turn is no longer in the required lifecycle state.",
      true,
    );
  }
  return row;
};

type DispatchingTurn = {
  readonly activationCommandId: string;
  readonly adopted: boolean;
  readonly row: TurnRow;
  readonly runtimeThreadId: string;
  readonly session: ReturnType<typeof readSession>;
};

const dispatchingBindings = (
  turn: DispatchingTurn,
  revisions: {
    readonly nextRevision: bigint;
    readonly nextSessionRevision: bigint;
  },
  recordedAt: string,
): readonly SQLInputValue[] => {
  const { executor } = turn.session;
  return [
    executor?.kind ?? "",
    executor?.connectionId ?? "",
    executor?.model ?? "",
    executor?.model ?? "",
    turn.runtimeThreadId,
    turn.activationCommandId,
    revisions.nextRevision,
    revisions.nextSessionRevision,
    recordedAt,
    turn.row.id,
    turn.row.revision,
  ];
};

const setDispatching = (
  database: DatabaseSync,
  turn: DispatchingTurn,
  recordedAt: string,
): Turn =>
  appendTurnEvent(database, {
    eventPayload: { turnId: turn.row.id },
    eventType: "turn.dispatching",
    mutateTurn: (revisions) => {
      if (turn.adopted) moveTurnToQueueFront(database, turn.row.id);
      const result = database
        .prepare(
          `UPDATE session_turns SET state = 'dispatching',
             harness = NULLIF(?, ''),
             connection_id = NULLIF(?, ''),
             model = NULLIF(?, ''),
             requested_model = NULLIF(?, ''),
             runtime_thread_id = ?,
             activation_command_id = ?,
             revision = ?, session_revision = ?, updated_at = ?
           WHERE turn_id = ? AND state = 'queued' AND revision = ?`,
        )
        .run(...dispatchingBindings(turn, revisions, recordedAt));
      requireChanged(result.changes);
      snapshotTurnTools(database, turn.session);
    },
    recordedAt,
    row: turn.row,
  });

const readyActivationSchema = Schema.Struct({
  activationCommandId: Schema.String,
  runtimeThreadId: Schema.String,
});
const decodeReadyActivation = Schema.decodeUnknownSync(readyActivationSchema);

const requireDispatchableSession = (
  database: DatabaseSync,
  sessionId: string,
) => {
  const session = readSession(database, sessionId);
  const activation = database
    .prepare(
      `SELECT command_id AS activationCommandId,
         runtime_thread_id AS runtimeThreadId
       FROM session_runtime_activations
       WHERE session_id = ? AND status = 'ready'`,
    )
    .get(sessionId);
  if (session.state !== "running" || activation === undefined) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The session runtime is not ready to dispatch a turn.",
      true,
    );
  }
  return { ...decodeReadyActivation(activation), session };
};

/**
 * A turn a Node stop cut holds an open request: the queue waits behind it, as
 * it waits behind a running turn that asks. The cut turn continues once the
 * person answers or the request expires; a turn an older Node settled as cut
 * resumes with a note then.
 */
const waitsOnPerson = (
  database: DatabaseSync,
  sessionId: string,
  now: string,
): boolean =>
  database
    .prepare(
      `SELECT 1 AS found FROM session_turns AS turn
       JOIN session_approvals AS approval ON approval.turn_id = turn.turn_id
       WHERE turn.session_id = ?
         AND (turn.state = 'outcome-unknown' OR
           (turn.state = 'queued' AND turn.resume_text IS NOT NULL))
         AND approval.status = 'pending' AND approval.expires_at > ?
       LIMIT 1`,
    )
    .get(sessionId, now) !== undefined;

const waitsOnUsageLimit = (
  database: DatabaseSync,
  sessionId: string,
): boolean =>
  database
    .prepare(
      "SELECT 1 FROM session_usage_limits WHERE session_id = ? AND retry_at IS NOT NULL",
    )
    .get(sessionId) !== undefined;

type ClaimedTurnSettings = Pick<
  NonNullable<Session["executor"]>,
  "effort" | "model"
> & { readonly useDefaultEffort?: true };

/**
 * A turn as its runtime gets it from a claim (the runtime port's
 * `ClaimedTurn`). `resumed` marks a turn a Node stop cut that continues as
 * itself: its runtime already holds the turn's first message. `settings` holds
 * the Session model and effort captured atomically at claim time.
 */
type ClaimedTurn = Turn & {
  readonly resumed?: "node_restart";
  readonly settings?: ClaimedTurnSettings;
};

const claimedSettingsOf = ({
  executor,
  useDefaultEffort,
}: ReturnType<typeof readSession>): ClaimedTurnSettings | undefined =>
  executor === undefined
    ? undefined
    : {
        ...(executor.effort === undefined ? {} : { effort: executor.effort }),
        ...(executor.model === undefined ? {} : { model: executor.model }),
        ...(useDefaultEffort === true ? { useDefaultEffort: true } : {}),
      };

/**
 * The claimed turn as its runtime gets it: carries the claim-time settings
 * snapshot, and for a cut turn gives its runtime the note in place of input.
 */
const withClaimedMetadata = (
  row: TurnRow,
  turn: Turn,
  settings: ClaimedTurnSettings | undefined,
): ClaimedTurn => ({
  ...turn,
  ...(row.resumeText === null
    ? {}
    : {
        input: { ...turn.input, text: row.resumeText },
        resumed: "node_restart" as const,
      }),
  ...(settings === undefined ? {} : { settings }),
});

const findQueuedTurn = (
  database: DatabaseSync,
  sessionId: string,
  adoptedTurnId?: string,
): TurnRow | undefined => {
  const select = `${turnSelect} WHERE session_id = ? AND state = 'queued'`;
  const raw =
    adoptedTurnId === undefined
      ? statementWithBigInts(
          database,
          `${select} ORDER BY sequence LIMIT 1`,
        ).get(sessionId)
      : statementWithBigInts(database, `${select} AND turn_id = ?`).get(
          sessionId,
          adoptedTurnId,
        );
  if (raw === undefined && adoptedTurnId !== undefined)
    throw makeNodeRuntimeError(
      "outcome_unknown",
      "The native wake's queued turn is gone. The runtime must recover before taking another turn.",
    );
  return raw === undefined ? undefined : decodeTurnRow(raw);
};

const hasActiveTurn = (database: DatabaseSync, sessionId: string) =>
  database
    .prepare(
      `SELECT 1 AS value FROM session_turns
       WHERE session_id = ? AND state IN ('dispatching', 'running') LIMIT 1`,
    )
    .get(sessionId) !== undefined;

type ClaimInput = {
  readonly adoptedTurnId?: string;
  readonly recordedAt: string;
};

const claimQueuedTurn = (
  database: DatabaseSync,
  sessionId: string,
  { adoptedTurnId, recordedAt }: ClaimInput,
): ClaimedTurn | undefined => {
  const ready = requireDispatchableSession(database, sessionId);
  if (hasActiveTurn(database, sessionId)) return;
  if (waitsOnPerson(database, sessionId, recordedAt)) return;
  if (findSessionGrantRefusal(database, sessionId) !== undefined) {
    // A revoked grant stops queued work; the check above spares a running turn.
    rejectPendingSessionTurns(database, sessionId, recordedAt);
    return;
  }
  if (waitsOnUsageLimit(database, sessionId)) return;
  const row = findQueuedTurn(database, sessionId, adoptedTurnId);
  if (row === undefined) return;
  const turn = setDispatching(
    database,
    { ...ready, adopted: adoptedTurnId !== undefined, row },
    recordedAt,
  );
  return withClaimedMetadata(row, turn, claimedSettingsOf(ready.session));
};
export const claimNextQueuedTurn = (
  database: DatabaseSync,
  sessionId: string,
  recordedAt: string,
) => claimQueuedTurn(database, sessionId, { recordedAt });

/** Claims the specific ledger entry for a turn the runtime already started. */
export const claimAdoptedQueuedTurn = (
  database: DatabaseSync,
  sessionId: string,
  input: { readonly adoptedTurnId: string; readonly recordedAt: string },
) => claimQueuedTurn(database, sessionId, input);

/**
 * The Session holds a cut turn that continues as itself: its runtime
 * conversation holds that turn, so a resume reopens the conversation even
 * when no other turn reached the runtime.
 */
export const holdsContinuedTurn = (
  database: DatabaseSync,
  sessionId: string,
): boolean =>
  database
    .prepare(
      `SELECT 1 AS found FROM session_turns
       WHERE session_id = ? AND state = 'queued' AND resume_text IS NOT NULL
       LIMIT 1`,
    )
    .get(sessionId) !== undefined;

/** Puts the cut turn back in its queue with the note, at the revisions its event takes. */
const requeueCutTurn = (
  database: DatabaseSync,
  input: {
    readonly nextRevision: bigint;
    readonly nextSessionRevision: bigint;
    readonly recordedAt: string;
    readonly row: { readonly id: string; readonly revision: bigint };
    readonly text: string;
  },
): void => {
  const result = database
    .prepare(
      `UPDATE session_turns SET state = 'queued', runtime_turn_id = NULL,
       signal = NULL, resume_text = ?, revision = ?, session_revision = ?,
       updated_at = ?
       WHERE turn_id = ? AND state IN ('dispatching', 'running')
         AND revision = ?`,
    )
    .run(
      input.text,
      input.nextRevision,
      input.nextSessionRevision,
      input.recordedAt,
      input.row.id,
      input.row.revision,
    );
  requireChanged(result.changes);
};

/** One continuation of a cut turn, which the cap on automatic resumes per hour counts. */
const recordResume = (
  database: DatabaseSync,
  row: { readonly id: string; readonly sessionId: string },
  recordedAt: string,
): void => {
  database
    .prepare(
      "INSERT INTO session_turn_resumes(turn_id, session_id, resumed_at) VALUES (?, ?, ?)",
    )
    .run(row.id, row.sessionId, recordedAt);
};

/**
 * Puts a turn a Node stop cut back at the head of its Session's queue as the
 * same turn, never settling it: its runtime gets `text` in place of the input,
 * which the row keeps. One `turn.queued` event, marked `resumed`, records the
 * continuation. A later stop may cut it again; each continuation writes its
 * own note.
 */
export const continueCutTurn = (
  database: DatabaseSync,
  input: { readonly text: string; readonly turnId: string },
  recordedAt: string,
): Turn => {
  const row = requireState(database, input.turnId, ["dispatching", "running"]);
  return appendTurnEvent(database, {
    eventPayload: {
      inputDigest: createHash("sha256").update(input.text).digest("hex"),
      resumed: "node_restart",
      turnId: row.id,
    },
    eventType: "turn.queued",
    mutateTurn: (revisions) => {
      requeueCutTurn(database, {
        ...revisions,
        recordedAt,
        row,
        text: input.text,
      });
      recordResume(database, row, recordedAt);
    },
    recordedAt,
    row,
  });
};

/**
 * Rewrites the note of a continued turn that still waits in the queue, such
 * as when the person answers the request it waited for. It changes what the
 * runtime gets, not the turn, so it writes no event. Answers whether it
 * changed the note: the same note again is no rewrite.
 */
export const rewriteResumeText = (
  database: DatabaseSync,
  input: { readonly text: string; readonly turnId: string },
): boolean =>
  database
    .prepare(
      `UPDATE session_turns SET resume_text = ?
       WHERE turn_id = ? AND state = 'queued' AND resume_text IS NOT NULL
         AND resume_text != ?`,
    )
    .run(input.text, input.turnId, input.text).changes === 1;

type RunningInput = {
  readonly nativeTurnId?: string;
  readonly runtimeTurnId: string;
  readonly turnId: string;
};

/** The write that moves a dispatched turn to running, at its next revisions. */
const setRunning = (
  database: DatabaseSync,
  input: RunningInput,
  update: {
    readonly nextRevision: bigint;
    readonly nextSessionRevision: bigint;
    readonly recordedAt: string;
    readonly row: TurnRow;
  },
): void => {
  const { nativeTurnId, runtimeTurnId } = input;
  const result = database
    .prepare(
      `UPDATE session_turns SET state = 'running', runtime_turn_id = ?,
       ${nativeTurnId === undefined ? "" : "native_turn_id = ?,"}
       revision = ?, session_revision = ?, updated_at = ?
       WHERE turn_id = ? AND state = 'dispatching' AND revision = ?`,
    )
    .run(
      runtimeTurnId,
      ...(nativeTurnId === undefined ? [] : [nativeTurnId]),
      update.nextRevision,
      update.nextSessionRevision,
      update.recordedAt,
      update.row.id,
      update.row.revision,
    );
  requireChanged(result.changes);
};

/** Marks a dispatched turn running under its runtime turn ID and, when the executor names one, its own ID of the turn. */
export const markTurnRunning = (
  database: DatabaseSync,
  input: RunningInput,
  recordedAt: string,
): Turn => {
  const row = requireState(database, input.turnId, ["dispatching"]);
  return appendTurnEvent(database, {
    eventPayload: { turnId: row.id },
    eventType: "turn.started",
    mutateTurn: ({ nextRevision, nextSessionRevision }) => {
      setRunning(database, input, {
        nextRevision,
        nextSessionRevision,
        recordedAt,
        row,
      });
    },
    recordedAt,
    row,
  });
};

const turnCompletionPayload = (input: CompleteTurnInput, row: TurnRow) => ({
  outputDigest: createHash("sha256").update(input.responseText).digest("hex"),
  ...(input.tokenUsage === undefined ? {} : { tokenUsage: input.tokenUsage }),
  turnId: row.id,
});

const completionTokenUsageJson = (
  input: CompleteTurnInput,
  row: TurnRow,
): null | string => {
  if (input.tokenUsage !== undefined) return JSON.stringify(input.tokenUsage);
  if (row.tokenUsageJson === null) return row.tokenUsageJson;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The running turn already contains terminal token usage.",
  );
};

/**
 * A reported model the protocol can carry, else empty text, which the update
 * stores as none so the Session's chosen model stands in.
 */
const reportedModel = (model: string | undefined): string =>
  model !== undefined && connectionModelIdSchema.safeParse(model).success
    ? model
    : "";

/** A reported running cost the protocol can carry, else none. */
const reportedTotal = (cost: number | undefined): number | undefined =>
  cost !== undefined && Number.isFinite(cost) && cost >= 0 ? cost : undefined;

/** The running cost the native conversation generation's last completed turn recorded, when one did. */
const previousSessionCost = (
  database: DatabaseSync,
  row: TurnRow,
): number | undefined => {
  const prior = database
    .prepare(
      `SELECT reported_session_cost_usd AS cost FROM session_turns
       WHERE session_id = ? AND state = 'completed'
         AND reported_session_cost_usd IS NOT NULL
         AND activation_command_id IS ?
         AND runtime_thread_id IS ?
         AND harness IS ?
         AND connection_id IS ?
       ORDER BY sequence DESC LIMIT 1`,
    )
    .get(
      row.sessionId,
      row.activationCommandId,
      row.runtimeThreadId,
      row.harness,
      row.connectionId,
    );
  return typeof prior?.cost === "number" ? prior.cost : undefined;
};

/**
 * The turn's own cost and the running total, as update bindings (empty text
 * binds as none). Claude reports a running total for its native session,
 * kept across a resume, so the turn's own cost is the rise since the last
 * total the same generation recorded. A new native conversation or a total
 * below the last one starts a new count and is the turn's own. A turn that
 * never completed records nothing, so its cost lands on the next completed
 * turn.
 */
const costBindings = (
  database: DatabaseSync,
  input: CompletedTurnUpdate,
): readonly [number | string, number | string] => {
  const total = reportedTotal(input.input.reportedSessionCostUsd);
  if (total === undefined) return ["", ""];
  const previous = previousSessionCost(database, input.row);
  const own =
    previous === undefined || total < previous ? total : total - previous;
  return [own, total];
};

/** The completion update's bindings, in its placeholder order. */
const completedTurnBindings = (
  database: DatabaseSync,
  input: CompletedTurnUpdate,
): readonly SQLInputValue[] => [
  input.input.responseText,
  input.tokenUsageJson,
  reportedModel(input.input.model),
  ...costBindings(database, input),
  input.nextRevision,
  input.nextSessionRevision,
  input.recordedAt,
  input.row.id,
  input.row.revision,
];

const liveCurrentModelSql = `(SELECT COALESCE(sessions.executor_model, binding.model)
  FROM sessions LEFT JOIN session_current_binding AS binding
    ON binding.session_id = sessions.session_id
  WHERE sessions.session_id = session_turns.session_id)`;

/**
 * Settles a running turn and records what it used: preserves the claimed
 * turn's executor, account and requested model (filling missing vendor
 * attribution from the live current binding when unpinned), writes the
 * reported model or else the claimed model for usage accounting, and records
 * the turn's own cost and the vendor's running total. Empty text binds as
 * none, and a Pi Session keeps executor and account none.
 */
const updateCompletedTurn = (
  database: DatabaseSync,
  input: CompletedTurnUpdate,
): void => {
  const result = database
    .prepare(
      `UPDATE session_turns SET state = 'completed',
         response_text = ?, token_usage_json = ?,
         harness = COALESCE(harness, (SELECT executor FROM session_current_binding
           WHERE session_id = session_turns.session_id)),
         connection_id = COALESCE(connection_id, (SELECT connection_id FROM session_current_binding
           WHERE session_id = session_turns.session_id)),
         requested_model = COALESCE(requested_model,
           CASE WHEN harness IS NULL AND connection_id IS NULL THEN ${liveCurrentModelSql} END),
         model = COALESCE(NULLIF(?, ''), model, requested_model,
           CASE WHEN harness IS NULL AND connection_id IS NULL THEN ${liveCurrentModelSql} END),
         reported_cost_usd = NULLIF(?, ''), reported_session_cost_usd = NULLIF(?, ''),
         revision = ?, session_revision = ?, updated_at = ?
       WHERE turn_id = ? AND state = 'running' AND revision = ?`,
    )
    .run(...completedTurnBindings(database, input));
  requireChanged(result.changes);
};

export const completeTurn = (
  database: DatabaseSync,
  input: CompleteTurnInput,
  recordedAt: string,
): Turn => {
  const row = requireState(database, input.turnId, ["running"]);
  const tokenUsageJson = completionTokenUsageJson(input, row);
  return appendTurnEvent(database, {
    // The digest covers the full response; the row keeps what fits the bound.
    eventPayload: turnCompletionPayload(input, row),
    eventType: "turn.completed",
    mutateTurn: ({ nextRevision, nextSessionRevision }) => {
      updateCompletedTurn(database, {
        input: {
          ...input,
          responseText: utf8Prefix(input.responseText, MAX_TURN_RESPONSE_BYTES),
        },
        nextRevision,
        nextSessionRevision,
        recordedAt,
        row,
        tokenUsageJson,
      });
    },
    recordedAt,
    row,
    settled: "completed",
  });
};

export const interruptTurn = (
  database: DatabaseSync,
  turnId: string,
  recordedAt: string,
): Turn => {
  const row = requireState(database, turnId, ["running"]);
  return appendTurnEvent(database, {
    eventPayload: { turnId: row.id },
    eventType: "turn.interrupted",
    mutateTurn: ({ nextRevision, nextSessionRevision }) => {
      const result = database
        .prepare(
          `UPDATE session_turns SET state = 'interrupted', revision = ?,
           session_revision = ?, updated_at = ?
           WHERE turn_id = ? AND state = 'running' AND revision = ?`,
        )
        .run(
          nextRevision,
          nextSessionRevision,
          recordedAt,
          row.id,
          row.revision,
        );
      requireChanged(result.changes);
    },
    recordedAt,
    row,
    settled: "interrupted",
  });
};

const updateFailedTurn = (
  database: DatabaseSync,
  input: FailedTurnUpdate,
): void => {
  const result = database
    .prepare(
      `UPDATE session_turns SET state = ?, failure_reason = ?,
       failure_code = NULLIF(?, ''), failure_message = NULLIF(?, ''),
       revision = ?,
       session_revision = ?, updated_at = ? WHERE turn_id = ?
       AND state IN ('queued', 'dispatching', 'running') AND revision = ?`,
    )
    .run(
      input.input.state,
      input.input.reason,
      input.input.failure?.code ?? "",
      input.input.failure?.message ?? "",
      input.nextRevision,
      input.nextSessionRevision,
      input.recordedAt,
      input.row.id,
      input.row.revision,
    );
  requireChanged(result.changes);
};

const failurePayload = (
  input: FailTurnInput,
  turnId: string,
  limited: ReturnType<typeof prepareUsageLimit> | undefined,
) => ({
  ...(input.failure === undefined ? {} : { failure: input.failure }),
  reason: input.reason,
  state: input.state,
  turnId,
  ...(limited === undefined ? {} : { usageLimit: limited.usageLimit }),
});

const failureLimit = (
  database: DatabaseSync,
  row: TurnRow,
  {
    input,
    recordedAt,
  }: {
    readonly input: FailTurnInput;
    readonly recordedAt: string;
  },
) =>
  input.state === "failed" && input.usageLimit !== undefined
    ? prepareUsageLimit(database, row, {
        limit: input.usageLimit,
        now: recordedAt,
      })
    : undefined;

export const failTurn = (
  database: DatabaseSync,
  input: FailTurnInput,
  recordedAt: string,
): Turn => {
  const row = requireState(database, input.turnId, TURN_FAILURE_SOURCE_STATES);
  const limited = failureLimit(database, row, { input, recordedAt });
  return appendTurnEvent(database, {
    eventPayload: failurePayload(input, row.id, limited),
    eventType: "turn.failed",
    mutateTurn: ({ nextRevision, nextSessionRevision }) => {
      updateFailedTurn(database, {
        input,
        nextRevision,
        nextSessionRevision,
        recordedAt,
        row,
      });
      if (limited !== undefined)
        persistUsageLimit(database, row.sessionId, limited);
    },
    recordedAt,
    row,
    settled: input.state,
  });
};

const listPendingSessionTurns = (
  database: DatabaseSync,
  sessionId: string,
  limit: number,
): readonly TurnRow[] =>
  statementWithBigInts(
    database,
    `${turnSelect} WHERE session_id = ?
     AND state IN ('queued', 'dispatching', 'running')
     ORDER BY sequence LIMIT ?`,
  )
    .all(sessionId, limit)
    .map(decodeTurnRow);

const requireBoundedPendingSessionTurns = (
  database: DatabaseSync,
  sessionId: string,
): readonly TurnRow[] => {
  const maximum = sessionRuntimePolicy.maximumPendingTurnsPerSession;
  const rows = listPendingSessionTurns(database, sessionId, maximum + 1);
  if (rows.length <= maximum) return rows;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The failed session exceeds the pending-turn bound.",
  );
};

const terminalizePendingSessionTurns = (
  database: DatabaseSync,
  input: {
    readonly queuedReason: PendingTurnFailureReason;
    readonly recordedAt: string;
    readonly sessionId: string;
  },
): number => {
  const rows = requireBoundedPendingSessionTurns(database, input.sessionId);
  rows.forEach((row) => {
    failTurn(
      database,
      row.state === "queued"
        ? { reason: input.queuedReason, state: "failed", turnId: row.id }
        : {
            reason: "runtime_exited",
            state: "outcome-unknown",
            turnId: row.id,
          },
      input.recordedAt,
    );
  });
  return rows.length;
};

export const failPendingSessionTurns = (
  database: DatabaseSync,
  sessionId: string,
  recordedAt: string,
): number =>
  terminalizePendingSessionTurns(database, {
    queuedReason: "runtime_failed",
    recordedAt,
    sessionId,
  });

/** Queued turns never ran (a stop or a revoked grant); the cut ended in-flight ones. */
export const rejectPendingSessionTurns = (
  database: DatabaseSync,
  sessionId: string,
  recordedAt: string,
): number =>
  terminalizePendingSessionTurns(database, {
    queuedReason: "turn_rejected",
    recordedAt,
    sessionId,
  });

export const failPendingSessionTurnsForRepositoryChange = (
  database: DatabaseSync,
  sessionId: string,
  recordedAt: string,
): number =>
  terminalizePendingSessionTurns(database, {
    queuedReason: "repository_changed",
    recordedAt,
    sessionId,
  });

export const listInFlightTurns = (
  database: DatabaseSync,
  limit: number,
): readonly TurnRow[] =>
  statementWithBigInts(
    database,
    `${turnSelect} WHERE state IN ('dispatching', 'running')
     ORDER BY sequence LIMIT ?`,
  )
    .all(limit)
    .map(decodeTurnRow);

/**
 * Settles a Session's dispatching or running turns as outcome unknown when its
 * runtime process ended, and leaves its queued turns queued. A turn claimed
 * durably but not yet registered with the runtime has no live record to settle,
 * so this reaches it by the ledger.
 */
export const failSessionInFlightTurns = (
  database: DatabaseSync,
  sessionId: string,
  recordedAt: string,
): number => {
  const rows = statementWithBigInts(
    database,
    `${turnSelect} WHERE session_id = ? AND state IN ('dispatching', 'running')
     ORDER BY sequence`,
  )
    .all(sessionId)
    .map(decodeTurnRow);
  rows.forEach((row) => {
    failTurn(
      database,
      { reason: "runtime_exited", state: "outcome-unknown", turnId: row.id },
      recordedAt,
    );
  });
  return rows.length;
};

const requireBoundedInFlightTurns = (
  database: DatabaseSync,
): readonly TurnRow[] => {
  const maximum =
    sessionRuntimePolicy.maximumSupportedActiveSessions *
    sessionRuntimePolicy.maximumPendingTurnsPerSession;
  const rows = listInFlightTurns(database, maximum + 1);
  if (rows.length <= maximum) return rows;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The recoverable in-flight turn bound is invalid.",
  );
};

const listFailedSessionRows = (database: DatabaseSync): readonly unknown[] =>
  database
    .prepare(
      `SELECT session_id AS sessionId FROM sessions WHERE state = 'failed'
       AND EXISTS (
         SELECT 1 FROM session_turns
         WHERE session_turns.session_id = sessions.session_id
         AND session_turns.state = 'queued'
       ) ORDER BY sequence LIMIT ?`,
    )
    .all(sessionRuntimePolicy.maximumSupportedActiveSessions + 1);

const reconcileFailedSessionTurns = (
  database: DatabaseSync,
  recordedAt: string,
): number => {
  const rows = listFailedSessionRows(database);
  if (rows.length > sessionRuntimePolicy.maximumSupportedActiveSessions) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The failed-session reconciliation bound is invalid.",
    );
  }
  return rows.reduce<number>((count, value) => {
    if (!Predicate.isObject(value) || typeof value.sessionId !== "string") {
      throw makeNodeRuntimeError(
        "storage_corrupt",
        "The failed-session reconciliation row is invalid.",
      );
    }
    return (
      count + failPendingSessionTurns(database, value.sessionId, recordedAt)
    );
  }, 0);
};

export const reconcileInFlightTurns = (
  database: DatabaseSync,
  recordedAt: string,
): number => {
  const rows = requireBoundedInFlightTurns(database);
  rows.forEach((row) => {
    failTurn(
      database,
      {
        reason: "runtime_exited",
        state: "outcome-unknown",
        turnId: row.id,
      },
      recordedAt,
    );
  });
  const count = rows.length + reconcileFailedSessionTurns(database, recordedAt);
  reconcileSessionActivity(database, recordedAt);
  return count;
};

/** A compaction the executor reported for a turn, as `turn.compacted` records it. */
export type TurnCompactionRecord = Extract<
  SessionEvent,
  { eventType: "turn.compacted" }
>["payload"];

/**
 * Appends one `turn.compacted` event for a turn that has started and not
 * ended; a late report for an ended turn records nothing. Returns whether it
 * recorded the event.
 */
export const recordTurnCompaction = (
  database: DatabaseSync,
  input: TurnCompactionRecord,
  recordedAt: string,
): boolean => {
  const row = readTurnRow(database, input.turnId);
  if (row.state !== "dispatching" && row.state !== "running") return false;
  appendTurnEvent(database, {
    eventPayload: { ...input, turnId: row.id },
    eventType: "turn.compacted",
    mutateTurn: ({ nextRevision, nextSessionRevision }) => {
      const result = database
        .prepare(
          `UPDATE session_turns SET revision = ?, session_revision = ?,
           updated_at = ? WHERE turn_id = ? AND revision = ?`,
        )
        .run(
          nextRevision,
          nextSessionRevision,
          recordedAt,
          row.id,
          row.revision,
        );
      requireChanged(result.changes);
    },
    recordedAt,
    row,
  });
  return true;
};

/**
 * Records what the harness reported about a turn, or clears one signal. A
 * turn that has started takes a signal, even before Maia records it as running
 * (the harness can report in the first frame), and a turn that has ended does
 * not, so a late report changes nothing. The status shows a signal once the
 * turn runs. When the stored value changes, the Session
 * gets a mark and the same transaction announces the new status. Returns
 * whether it changed.
 */
export const setTurnSignal = (
  database: DatabaseSync,
  input: TurnSignalChange & { readonly turnId: string },
  recordedAt: string,
): boolean =>
  inImmediateTransaction(database, () => {
    const row =
      "set" in input
        ? database
            .prepare(
              `UPDATE session_turns SET signal = ?
             WHERE turn_id = ? AND state IN ('dispatching', 'running')
               AND (signal IS NULL OR signal != ?)
             RETURNING session_id AS sessionId`,
            )
            .get(input.set, input.turnId, input.set)
        : database
            .prepare(
              `UPDATE session_turns SET signal = NULL
             WHERE turn_id = ? AND state IN ('dispatching', 'running')
               AND (signal = ? OR signal = 'unknown')
             RETURNING session_id AS sessionId`,
            )
            .get(input.turnId, input.clear);
    if (typeof row?.sessionId !== "string") return false;
    markSessionActivity(database, row.sessionId, recordedAt);
    return true;
  });
