import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import { wrapStoreWrite } from "../../../storage/journal/index.js";
import { inImmediateTransaction } from "../../../storage/transaction/index.js";

import {
  listRemoteChildWatches,
  recordRemoteChildRead,
  type RemoteChildWatch,
} from "./remote.js";
import {
  assignChildWakeBatches,
  type ChildWakeEvent,
  findChildWakeTurn,
  listPendingChildWakes,
  type PendingChildWakeBatch,
  refuseArchivedParentWakes,
  refuseSettledApprovalWakes,
  reviveCoalescedWakes,
  settleChildWake,
} from "./storage.js";

/** What the parent-wake sender reads and writes, at the Node's writer lock. */
export type ChildWakeDatabaseOperations = {
  /** The parent turn a wake's command queued already, if any. */
  readonly findChildWakeTurn: (input: {
    readonly commandId: string;
    readonly parentSessionId: string;
  }) => Effect.Effect<string | undefined, NodeRuntimeError>;
  /**
   * Refuses the wakes of archived parents and of requests that no longer
   * wait, names each parent's next batch, then lists the batches after the
   * row `afterRowId` names.
   */
  readonly listPendingChildWakes: (
    afterRowId: number,
  ) => Effect.Effect<readonly PendingChildWakeBatch[], NodeRuntimeError>;
  /** The children on other Nodes whose parents here take their wakes. */
  readonly listRemoteChildWatches: () => Effect.Effect<
    readonly RemoteChildWatch[],
    NodeRuntimeError
  >;
  /** Records the wakes one read of a child on another Node found, and its cursor. */
  readonly recordRemoteChildRead: (input: {
    readonly cursor: string;
    readonly events: readonly ChildWakeEvent[];
    readonly watch: RemoteChildWatch;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly settleChildWake: (
    input: { readonly batchKey: string } & (
      { readonly refusalCode: string } | { readonly wakeTurnId: string }
    ),
  ) => Effect.Effect<void, NodeRuntimeError>;
};

/** The reads and writes of children on other Nodes. */
const remoteChildOperations = ({
  database,
  semaphore,
}: {
  readonly database: DatabaseSync;
  readonly semaphore: Semaphore.Semaphore;
}): Pick<
  ChildWakeDatabaseOperations,
  "listRemoteChildWatches" | "recordRemoteChildRead"
> => ({
  listRemoteChildWatches: () =>
    wrapStoreWrite(semaphore, Effect.void, () =>
      listRemoteChildWatches(database),
    ),
  recordRemoteChildRead: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) => {
      inImmediateTransaction(database, () => {
        recordRemoteChildRead(database, { ...input, recordedAt });
      });
    }),
});

/** Parent-wake storage over the Node's one connection; the wake rows are the Node's own state and carry no receipt. */
export const makeChildWakeDatabaseOperations = ({
  database,
  semaphore,
}: {
  readonly database: DatabaseSync;
  readonly semaphore: Semaphore.Semaphore;
}): ChildWakeDatabaseOperations => ({
  findChildWakeTurn: (input) =>
    wrapStoreWrite(semaphore, Effect.void, () =>
      findChildWakeTurn(database, input),
    ),
  listPendingChildWakes: (afterRowId) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      inImmediateTransaction(database, () => {
        refuseArchivedParentWakes(database, recordedAt);
        refuseSettledApprovalWakes(database, recordedAt);
        reviveCoalescedWakes(database, recordedAt);
        assignChildWakeBatches(database);
        return listPendingChildWakes(database, afterRowId);
      }),
    ),
  ...remoteChildOperations({ database, semaphore }),
  settleChildWake: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) => {
      inImmediateTransaction(database, () => {
        settleChildWake(database, { ...input, recordedAt });
        reviveCoalescedWakes(database, recordedAt);
      });
    }),
});
