import type { DatabaseSync } from "node:sqlite";

import { listAggregateEvents } from "../events/index.js";
import {
  appendDerivedEvent,
  getAggregateRevision,
} from "../storage/journal/index.js";

const NODE = { aggregateId: "node", aggregateType: "node" } as const;

/** A run that began with `node.started` and never wrote `node.stopping` ended in a crash. */
const previousShutdown = (database: DatabaseSync): "clean" | "unclean" => {
  const revision = getAggregateRevision(database, NODE);
  if (revision === undefined) return "clean";
  const [last] = listAggregateEvents(database, {
    ...NODE,
    afterAggregateSequence: String(BigInt(revision) - 1n),
    limit: 1,
  });
  return last?.eventType === "node.started" ? "unclean" : "clean";
};

/** Appends `node.started` with how the previous run ended, in the caller's transaction. */
export const appendNodeStarted = (
  database: DatabaseSync,
  recordedAt: string,
): void => {
  appendDerivedEvent(database, {
    ...NODE,
    kind: "node.started",
    payloadJson: JSON.stringify({
      previousShutdown: previousShutdown(database),
    }),
    recordedAt,
  });
};

/** Appends `node.stopping`, in the caller's transaction. */
export const appendNodeStopping = (
  database: DatabaseSync,
  input: { readonly reason: "stop"; readonly recordedAt: string },
): void => {
  appendDerivedEvent(database, {
    ...NODE,
    kind: "node.stopping",
    payloadJson: JSON.stringify({ reason: input.reason }),
    recordedAt: input.recordedAt,
  });
};

/** Appends `update.done` once per update ID; a repeat call finds the event and adds none. */
export const appendUpdateDone = (
  database: DatabaseSync,
  input: {
    readonly recordedAt: string;
    readonly to: string;
    readonly updateId: string;
  },
): boolean => {
  const aggregate = { aggregateId: input.updateId, aggregateType: "update" };
  if (getAggregateRevision(database, aggregate) !== undefined) return false;
  appendDerivedEvent(database, {
    ...aggregate,
    kind: "update.done",
    payloadJson: JSON.stringify({ to: input.to, updateId: input.updateId }),
    recordedAt: input.recordedAt,
  });
  return true;
};

/** A change of host memory level; the registry's payload schema checks the values. */
export type MemoryChange = {
  readonly availablePercent: number;
  readonly level: string;
  readonly previousLevel: string;
  readonly thresholdPercent: number;
};

/**
 * Appends `node.memory.changed`, in the caller's transaction. It has its own
 * subject: on the Node's, a crash after one would hide an unclean shutdown
 * that `node.started` reports from the last event.
 */
export const appendMemoryChanged = (
  database: DatabaseSync,
  input: MemoryChange & { readonly recordedAt: string },
): void => {
  const { recordedAt, ...payload } = input;
  appendDerivedEvent(database, {
    aggregateId: "memory",
    aggregateType: "node",
    kind: "node.memory.changed",
    payloadJson: JSON.stringify(payload),
    recordedAt,
  });
};

/** Appends `admission.refused`, in the caller's transaction. */
export const appendAdmissionRefused = (
  database: DatabaseSync,
  input: {
    readonly droppedSinceLast?: number;
    readonly reasonClass: string;
    readonly recordedAt: string;
    readonly scope: string;
    readonly sessionId?: string;
  },
): void => {
  appendDerivedEvent(database, {
    aggregateId: "admission",
    aggregateType: "admission",
    kind: "admission.refused",
    payloadJson: JSON.stringify({
      ...(input.droppedSinceLast === undefined
        ? {}
        : { droppedSinceLast: input.droppedSinceLast }),
      reasonClass: input.reasonClass,
      scope: input.scope,
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    }),
    recordedAt: input.recordedAt,
  });
};
