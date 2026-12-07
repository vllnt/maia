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
 * A fresh runtime needs the turns before its start until an ordinary turn
 * acknowledges acceptance. A native resume keeps that same boundary. No
 * start marker means an older or adopted native runtime, whose history the
 * Node must not replay. The registry declares which lines run as commands.
 */
export const readSessionRestartHandoff = (
  database: DatabaseSync,
  input: Omit<HandoffInput, "readTurn">,
  readTurn: HandoffInput["readTurn"],
):
  | undefined
  | { readonly asOf: string; readonly beforeSessionRevision: string } => {
  const started = readLatestAggregateEvent(database, {
    aggregateId: input.sessionId,
    aggregateType: "session",
    eventType: "session.runtime.started",
  });
  if (
    started === undefined ||
    hasOrdinaryAcknowledgement(
      database,
      { ...input, readTurn },
      started.aggregateSequence,
    )
  )
    return;
  return {
    asOf: started.recordedAt,
    beforeSessionRevision: started.aggregateSequence,
  };
};
