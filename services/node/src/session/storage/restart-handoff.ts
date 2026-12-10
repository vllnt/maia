import type { DatabaseSync } from "node:sqlite";

import type { Turn } from "@maiaos/protocol";
import { Schema } from "effect";

import {
  listAggregateEvents,
  type PersistedEvent,
  readLatestAggregateEvent,
} from "../../events/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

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

/**
 * A fresh or switched runtime needs the turns before its start/switch until an
 * ordinary turn durably acknowledges acceptance (`turn.started`).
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
  const s = latest("session.runtime.started");
  const w = latest("session.executor.switched");
  const m =
    s && (!w || BigInt(s.aggregateSequence) >= BigInt(w.aggregateSequence))
      ? s
      : w;
  const ack = (seq: string) =>
    hasOrdinaryAcknowledgement(database, { ...input, readTurn }, seq);
  if (m === undefined || ack(m.aggregateSequence)) return;
  const pending =
    w && !ack(w.aggregateSequence) ? decodeSwitch(w.payloadJson) : undefined;
  return {
    asOf: m.recordedAt,
    beforeSessionRevision: m.aggregateSequence,
    ...(pending?._tag === "Some" ? { switched: pending.value } : {}),
  };
};
