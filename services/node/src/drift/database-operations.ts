import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreWrite } from "../storage/journal/index.js";

import { sweepDriftStates } from "./store.js";

export type DriftDatabaseOperations = {
  /** One sweep pass at the Node's writer lock; returns the next page's cursor. */
  readonly sweepDrift: (input: {
    readonly after: string;
    readonly watchingSince: number;
  }) => Effect.Effect<string, NodeRuntimeError>;
};

/** Goal-drift storage over the Node's one connection. */
export const makeDriftDatabaseOperations = ({
  database,
  semaphore,
}: {
  readonly database: DatabaseSync;
  readonly semaphore: Semaphore.Semaphore;
}): DriftDatabaseOperations => ({
  sweepDrift: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      sweepDriftStates(database, { ...input, now }),
    ),
});
