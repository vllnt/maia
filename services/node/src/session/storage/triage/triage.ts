import { createHash } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import {
  type SessionReadMarkParameters,
  type SessionReadMarkResult,
  sessionReadMarkResultSchema,
  type SessionSnoozeClearParameters,
  type SessionSnoozeClearResult,
  sessionSnoozeClearResultSchema,
  type SessionSnoozeSetParameters,
  type SessionSnoozeSetResult,
  sessionSnoozeSetResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import { inImmediateTransaction } from "../../../storage/transaction/index.js";

import { readSessionTriage } from "./read.js";

/** The journal subject of a person's triage: apart from the Session's own, so its revision stays. */
const TRIAGE_AGGREGATE_TYPE = "session-triage";

type TriageInput<TParameters> = {
  readonly actorId: string;
  readonly parameters: TParameters;
  readonly requestDigest: string;
};

type TriageMethod =
  "session.read.mark" | "session.snooze.clear" | "session.snooze.set";

/** The digest a retry under the same command ID must match. */
export const sessionTriageRequestDigest = (
  method: TriageMethod,
  parameters:
    | SessionReadMarkParameters
    | SessionSnoozeClearParameters
    | SessionSnoozeSetParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        method,
        parameters.commandId,
        parameters.sessionId,
        "until" in parameters ? parameters.until : "",
      ]),
    )
    .digest("hex");

/** One triage write's run: the database, the person's request and the time. */
type Step = {
  readonly database: DatabaseSync;
  readonly input: TriageInput<SessionReadMarkParameters>;
  readonly recordedAt: string;
};

/** One triage write: the columns it sets on the person's row and how the journal names it. */
type TriageWrite<TResult> = {
  /** Refuses a new command before it writes; a replay skips it and answers its first receipt. */
  readonly check?: () => void;
  readonly eventType: "session.read.marked" | "session.snooze.changed";
  readonly method: TriageMethod;
  readonly parse: (value: unknown) => TResult;
  readonly payload: Readonly<Record<string, string>>;
  /** The `SET` assignments; their binds precede the row's own. */
  readonly set: string;
  readonly values: readonly SQLInputValue[];
};

const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

/** Refuses a Session the Node does not hold, in the words a Session read uses. */
const requireSession = (database: DatabaseSync, sessionId: string) => {
  const held = database
    .prepare("SELECT 1 AS held FROM sessions WHERE session_id = ?")
    .get(sessionId);
  if (held === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Session was not found on this Node. Select the Node that holds it, then try again.",
    );
};

/**
 * Sets the write's columns on the person's row of a Session the Node holds,
 * making the row first, and answers the person's triage after it as JSON.
 */
const applyWrite = <TResult>(
  { database, input, recordedAt }: Step,
  write: TriageWrite<TResult>,
): string => {
  const {
    actorId,
    parameters: { sessionId },
  } = input;
  requireSession(database, sessionId);
  database
    .prepare(
      `INSERT OR IGNORE INTO session_triage(actor_id, session_id, updated_at)
       VALUES (?, ?, ?)`,
    )
    .run(actorId, sessionId, recordedAt);
  database
    .prepare(
      `UPDATE session_triage SET ${write.set}, updated_at = ?
       WHERE actor_id = ? AND session_id = ?`,
    )
    .run(...write.values, recordedAt, actorId, sessionId);
  return JSON.stringify(
    readSessionTriage(database, {
      actorId,
      now: recordedAt,
      sessionIds: [sessionId],
    }).get(sessionId),
  );
};

const commitTriage = <TResult>(
  step: Step,
  write: TriageWrite<TResult>,
): PersistedCommandResult => {
  const { database, input, recordedAt } = step;
  const { actorId, parameters, requestDigest } = input;
  const { commandId, sessionId } = parameters;
  write.check?.();
  const resultJson = applyWrite(step, write);
  const payload = { actorId, sessionId, ...write.payload };
  return commitCommandInCurrentTransaction(
    database,
    {
      actorId,
      aggregateId: sessionId,
      aggregateType: TRIAGE_AGGREGATE_TYPE,
      commandId,
      eventPayloadJson: JSON.stringify(payload),
      eventType: write.eventType,
      method: write.method,
      requestDigest,
      resultJson,
      targetId: sessionId,
      targetType: "session",
    },
    recordedAt,
  );
};

const resultOf = <TResult>(
  write: TriageWrite<TResult>,
  commandId: string,
  result: PersistedCommandResult,
): TResult => {
  try {
    return write.parse({
      delivery: result.duplicate ? "duplicate" : "new",
      method: write.method,
      receipt: commandReceiptFromPersisted(commandId, result),
      triage: decodeJson(result.resultJson),
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted Session triage result is invalid.",
    );
  }
};

/** Runs a triage write once, or replays it under the same command ID. */
const runTriage = <TResult>(
  step: Step,
  write: TriageWrite<TResult>,
): TResult => {
  const { database, input } = step;
  const { actorId, parameters, requestDigest } = input;
  const result = inImmediateTransaction(
    database,
    () =>
      findPersistedCommand(database, {
        actorId,
        commandId: parameters.commandId,
        method: write.method,
        requestDigest,
      }) ?? commitTriage(step, write),
  );
  return resultOf(write, parameters.commandId, result);
};

/**
 * Marks the Session read for the person: up to now, or up to its newest
 * record or inbox item when that is later, so nothing it holds stays unread.
 */
export const markSessionRead = (
  database: DatabaseSync,
  input: TriageInput<SessionReadMarkParameters>,
  recordedAt: string,
): SessionReadMarkResult =>
  runTriage(
    { database, input, recordedAt },
    {
      eventType: "session.read.marked",
      method: "session.read.mark",
      parse: (value) => sessionReadMarkResultSchema.parse(value),
      payload: {},
      set: `read_at = MAX(?,
        COALESCE((SELECT MAX(r.recorded_at) FROM session_stream_records r
          WHERE r.session_id = session_triage.session_id), ''),
        COALESCE((SELECT MAX(i.created_at) FROM inbox_items i
          WHERE i.principal_id = session_triage.actor_id
            AND i.session_id = session_triage.session_id), ''))`,
      values: [recordedAt],
    },
  );

/** Snoozes the Session for the person until an exact later time. */
export const setSessionSnooze = (
  database: DatabaseSync,
  input: TriageInput<SessionSnoozeSetParameters>,
  recordedAt: string,
): SessionSnoozeSetResult => {
  const snoozedUntil = new Date(input.parameters.until).toISOString();
  return runTriage(
    { database, input, recordedAt },
    {
      check: () => {
        if (snoozedUntil <= recordedAt)
          throw makeNodeRuntimeError(
            "frame_invalid",
            "Snooze until a time that has not passed.",
          );
      },
      eventType: "session.snooze.changed",
      method: "session.snooze.set",
      parse: (value) => sessionSnoozeSetResultSchema.parse(value),
      payload: { snoozedUntil },
      set: "snoozed_until = ?, snoozed_at = ?",
      values: [snoozedUntil, recordedAt],
    },
  );
};

/** Ends the person's snooze of the Session; a Session not snoozed stays so. */
export const clearSessionSnooze = (
  database: DatabaseSync,
  input: TriageInput<SessionSnoozeClearParameters>,
  recordedAt: string,
): SessionSnoozeClearResult =>
  runTriage(
    { database, input, recordedAt },
    {
      eventType: "session.snooze.changed",
      method: "session.snooze.clear",
      parse: (value) => sessionSnoozeClearResultSchema.parse(value),
      payload: {},
      set: "snoozed_until = NULL, snoozed_at = NULL",
      values: [],
    },
  );
