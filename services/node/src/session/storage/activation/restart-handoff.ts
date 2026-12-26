import type { DatabaseSync } from "node:sqlite";

import type { Turn } from "@maiaos/protocol";
import { Schema } from "effect";

import {
  listAggregateEvents,
  type PersistedEvent,
  readLatestAggregateEvent,
} from "../../../events/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { getAggregateRevision } from "../../../storage/journal/index.js";

const EVENT_PAGE_SIZE = 100;
const decodeStartedTurn = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ turnId: Schema.String })),
);
const endSchema = Schema.Struct({
  executor: Schema.String,
  model: Schema.optional(Schema.String),
});
const decodeSwitch = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ from: endSchema, to: endSchema })),
);

type HandoffInput = {
  readonly isDeclaredCommand: (text: string) => boolean;
  readonly readTurn: (turnId: string) => Pick<Turn, "input" | "sessionId">;
  readonly sessionId: string;
};

const isOrdinaryAcknowledgement = (
  input: HandoffInput,
  event: PersistedEvent,
): boolean => {
  if (event.eventType !== "turn.started") return false;
  const { turnId } = decodeStartedTurn(event.payloadJson);
  const turn = input.readTurn(turnId);
  if (turn.sessionId !== input.sessionId)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The accepted turn does not belong to its Session.",
    );
  return !input.isDeclaredCommand(turn.input.text);
};

const hasOrdinaryAcknowledgement = (
  database: DatabaseSync,
  input: HandoffInput,
  afterAggregateSequence: string,
): boolean => {
  const events = listAggregateEvents(database, {
    afterAggregateSequence,
    aggregateId: input.sessionId,
    aggregateType: "session",
    limit: EVENT_PAGE_SIZE,
  });
  if (events.some((event) => isOrdinaryAcknowledgement(input, event)))
    return true;
  const last = events.at(-1);
  return (
    events.length === EVENT_PAGE_SIZE &&
    last !== undefined &&
    hasOrdinaryAcknowledgement(database, input, last.aggregateSequence)
  );
};

/** The handoff the Node keeps for a Session, so a prune of its events loses nothing. */
type HandoffRow = {
  readonly asOf: string;
  readonly beforeRevision: string;
  readonly switchedJson?: string;
};

const decodeHandoffRow = Schema.decodeUnknownSync(
  Schema.Struct({
    asOf: Schema.String,
    beforeRevision: Schema.BigInt,
    switchedJson: Schema.NullOr(Schema.String),
  }),
);

const readHandoffRow = (
  database: DatabaseSync,
  sessionId: string,
): HandoffRow | undefined => {
  const statement = database.prepare(
    `SELECT as_of AS asOf, before_revision AS beforeRevision,
       switched_json AS switchedJson
     FROM session_restart_handoffs WHERE session_id = ?`,
  );
  statement.setReadBigInts(true);
  const row = statement.get(sessionId);
  if (row === undefined) return undefined;
  const { asOf, beforeRevision, switchedJson } = decodeHandoffRow(row);
  return {
    asOf,
    beforeRevision: beforeRevision.toString(),
    ...(switchedJson === null ? {} : { switchedJson }),
  };
};

const UPSERT_HANDOFF_SQL = `INSERT INTO session_restart_handoffs(session_id, before_revision, as_of, switched_json)
VALUES (?, ?, ?, NULLIF(?, '')) ON CONFLICT(session_id) DO UPDATE SET
  before_revision = excluded.before_revision, as_of = excluded.as_of,
  switched_json = COALESCE(excluded.switched_json, switched_json)`;

/**
 * Records the handoff a start or switch leaves pending, at the Session's
 * revision, in the caller's transaction, right after its event. A start
 * keeps the switch a pending row already holds.
 */
export const notePendingHandoff = (
  database: DatabaseSync,
  input: {
    readonly recordedAt: string;
    readonly sessionId: string;
    readonly switchedJson?: string;
  },
): void => {
  const revision = getAggregateRevision(database, {
    aggregateId: input.sessionId,
    aggregateType: "session",
  });
  if (revision === undefined)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Session's handoff has no revision.",
    );
  database
    .prepare(UPSERT_HANDOFF_SQL)
    .run(
      input.sessionId,
      BigInt(revision),
      input.recordedAt,
      input.switchedJson ?? "",
    );
};

/** An ordinary turn started, so the runtime has the Session's pending handoff. */
export const acknowledgeHandoff = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  database
    .prepare("DELETE FROM session_restart_handoffs WHERE session_id = ?")
    .run(sessionId);
};

type HandoffMark = {
  readonly aggregateSequence: string;
  readonly recordedAt: string;
};

/** The newest of the kept row and the journal's latest start and switch. */
const newestMark = (
  row: HandoffRow | undefined,
  marks: readonly (HandoffMark | undefined)[],
): HandoffMark | undefined => {
  const present = [
    ...marks,
    row && { aggregateSequence: row.beforeRevision, recordedAt: row.asOf },
  ].filter((mark): mark is HandoffMark => mark !== undefined);
  return present.reduce<HandoffMark | undefined>(
    (newest, mark) =>
      newest === undefined ||
      BigInt(mark.aggregateSequence) > BigInt(newest.aggregateSequence)
        ? mark
        : newest,
    present[0],
  );
};

/** The switch still pending: the journal's latest one, or the kept row's once a prune deleted it. */
const pendingSwitchJson = (
  switched: PersistedEvent | undefined,
  row: HandoffRow | undefined,
  acknowledged: (seq: string) => boolean,
): string | undefined => {
  if (switched === undefined) return row?.switchedJson;
  return acknowledged(switched.aggregateSequence)
    ? undefined
    : switched.payloadJson;
};

/**
 * A fresh or switched runtime needs the turns before its start/switch until an
 * ordinary turn durably acknowledges acceptance (`turn.started`). The Node's
 * kept row stands in for a start or switch a prune deleted; a Session with no
 * row reads the journal alone.
 */
export const readSessionRestartHandoff = (
  database: DatabaseSync,
  input: Omit<HandoffInput, "readTurn">,
  readTurn: HandoffInput["readTurn"],
) => {
  const latest = (eventType: string) =>
    readLatestAggregateEvent(database, {
      aggregateId: input.sessionId,
      aggregateType: "session",
      eventType,
    });
  const w = latest("session.executor.switched");
  const row = readHandoffRow(database, input.sessionId);
  const m = newestMark(row, [latest("session.runtime.started"), w]);
  const ack = (seq: string) =>
    hasOrdinaryAcknowledgement(database, { ...input, readTurn }, seq);
  if (m === undefined || ack(m.aggregateSequence)) return;
  const switchedJson = pendingSwitchJson(w, row, ack);
  const pending =
    switchedJson === undefined ? undefined : decodeSwitch(switchedJson);
  return {
    asOf: m.recordedAt,
    beforeSessionRevision: m.aggregateSequence,
    ...(pending?._tag === "Some" ? { switched: pending.value } : {}),
  };
};
