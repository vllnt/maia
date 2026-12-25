import { Effect, type Semaphore } from "effect";

import {
  acknowledgeTurnInterrupt,
  claimPreparedTurnInterrupt,
  fenceTurnInterruptUnknown,
  prepareTurnInterrupt,
  readTurnInterrupt,
  settleRuntimeTurnInterrupt,
  settleTurnInterrupt,
} from "../../../session/turn/storage/index.js";
import type { SqliteDatabase } from "../open/index.js";
import type { NodeDatabaseOperations } from "../operations/index.js";

import { withSessionWrite, wrapSessionRead } from "./access.js";

type TurnInterruptOperations = Pick<
  NodeDatabaseOperations,
  | "acknowledgeTurnInterrupt"
  | "claimPreparedTurnInterrupt"
  | "fenceTurnInterruptUnknown"
  | "prepareTurnInterrupt"
  | "readTurnInterrupt"
  | "settleRuntimeTurnInterrupt"
  | "settleTurnInterrupt"
>;

const makeTurnInterruptPrepareOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  TurnInterruptOperations,
  "prepareTurnInterrupt" | "readTurnInterrupt"
> => ({
  prepareTurnInterrupt: Effect.fn("Turn.interrupt")(function* (input) {
    return yield* withSessionWrite(
      semaphore,
      "The Maia turn interrupt could not be persisted.",
      (recordedAt) => prepareTurnInterrupt(database, input, recordedAt),
    );
  }),
  readTurnInterrupt: Effect.fn("Turn.interrupt.read")(function* (commandId) {
    return yield* wrapSessionRead(() => readTurnInterrupt(database, commandId));
  }),
});

const makeTurnInterruptClaimOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  TurnInterruptOperations,
  "acknowledgeTurnInterrupt" | "claimPreparedTurnInterrupt"
> => ({
  acknowledgeTurnInterrupt: Effect.fn("Turn.interrupt.acknowledge")(
    function* (commandId) {
      return yield* withSessionWrite(
        semaphore,
        "The turn interrupt acknowledgement could not be persisted.",
        (recordedAt) =>
          acknowledgeTurnInterrupt(database, commandId, recordedAt),
      );
    },
  ),
  claimPreparedTurnInterrupt: Effect.fn("Turn.interrupt.claim")(
    function* (commandId) {
      return yield* withSessionWrite(
        semaphore,
        "The turn interrupt could not be claimed.",
        (recordedAt) =>
          claimPreparedTurnInterrupt(database, commandId, recordedAt),
      );
    },
  ),
});

const makeTurnInterruptFenceOperation = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<TurnInterruptOperations, "fenceTurnInterruptUnknown"> => ({
  fenceTurnInterruptUnknown: Effect.fn("Turn.interrupt.fenceUnknown")(
    function* (commandId) {
      return yield* withSessionWrite(
        semaphore,
        "The turn interrupt could not be fenced.",
        (recordedAt) =>
          fenceTurnInterruptUnknown(database, commandId, recordedAt),
      );
    },
  ),
});

const makeTurnInterruptRuntimeSettleOperation = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<TurnInterruptOperations, "settleRuntimeTurnInterrupt"> => ({
  settleRuntimeTurnInterrupt: Effect.fn("Turn.interrupt.settleRuntime")(
    function* (turnId) {
      return yield* withSessionWrite(
        semaphore,
        "The runtime turn interrupt could not be settled.",
        (recordedAt) =>
          settleRuntimeTurnInterrupt(database, turnId, recordedAt),
      );
    },
  ),
});

const makeTurnInterruptCommandSettleOperation = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<TurnInterruptOperations, "settleTurnInterrupt"> => ({
  settleTurnInterrupt: Effect.fn("Turn.interrupt.settle")(
    function* (commandId) {
      return yield* withSessionWrite(
        semaphore,
        "The turn interrupt could not be settled.",
        (recordedAt) => settleTurnInterrupt(database, commandId, recordedAt),
      );
    },
  ),
});

const makeTurnInterruptSettleOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  TurnInterruptOperations,
  | "fenceTurnInterruptUnknown"
  | "settleRuntimeTurnInterrupt"
  | "settleTurnInterrupt"
> => ({
  ...makeTurnInterruptFenceOperation(database, semaphore),
  ...makeTurnInterruptRuntimeSettleOperation(database, semaphore),
  ...makeTurnInterruptCommandSettleOperation(database, semaphore),
});

const makeTurnInterruptProgressOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  TurnInterruptOperations,
  | "acknowledgeTurnInterrupt"
  | "claimPreparedTurnInterrupt"
  | "fenceTurnInterruptUnknown"
  | "settleRuntimeTurnInterrupt"
  | "settleTurnInterrupt"
> => ({
  ...makeTurnInterruptClaimOperations(database, semaphore),
  ...makeTurnInterruptSettleOperations(database, semaphore),
});

export const makeTurnInterruptOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  TurnInterruptOperations,
  | "acknowledgeTurnInterrupt"
  | "claimPreparedTurnInterrupt"
  | "fenceTurnInterruptUnknown"
  | "prepareTurnInterrupt"
  | "readTurnInterrupt"
  | "settleRuntimeTurnInterrupt"
  | "settleTurnInterrupt"
> => ({
  ...makeTurnInterruptPrepareOperations(database, semaphore),
  ...makeTurnInterruptProgressOperations(database, semaphore),
});
