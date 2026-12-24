import type { DatabaseSync } from "node:sqlite";

import { DateTime, Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { SessionAttentionFacts } from "../../session/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../../storage/journal/index.js";
import { readSessionAttentionFacts } from "../attention/index.js";

import {
  runLedgerCommandIdentity,
  type RunLedgerMutationRequest,
  type RunLedgerRequest,
  type RunLedgerResult,
} from "./contract.js";
import { createRunLedger } from "./create.js";
import { dispatchRunLedgerTask, type TurnTextGuard } from "./dispatch.js";
import type { RunLedgerIdentifiers } from "./journal.js";
import {
  listRunLedgers,
  listRunLedgerTasks,
  showRunLedgerTask,
} from "./reads.js";
import { settleRunLedgerTask } from "./settle.js";

type ReadRequest = Exclude<RunLedgerRequest, RunLedgerMutationRequest>;

/** Durable Run ledger authority over the Node database, serialized with every write. */
export type RunLedgerStore = {
  readonly attention: (
    sessionIds: readonly string[],
  ) => Effect.Effect<
    ReadonlyMap<string, SessionAttentionFacts>,
    NodeRuntimeError
  >;
  /** Commits one command, or replays the receipt of its command id. */
  readonly mutate: (input: {
    readonly actorId: string;
    readonly ids: RunLedgerIdentifiers;
    readonly request: RunLedgerMutationRequest;
    /** The declared-command guard a dispatched brief passes (D-327, D-340). */
    readonly turnText: TurnTextGuard;
  }) => Effect.Effect<RunLedgerResult, NodeRuntimeError>;
  readonly read: (
    request: ReadRequest,
  ) => Effect.Effect<RunLedgerResult, NodeRuntimeError>;
};

type StoreInput = {
  readonly database: DatabaseSync;
  readonly semaphore: Semaphore.Semaphore;
};

const mutateWith = (
  database: DatabaseSync,
  input: Parameters<RunLedgerStore["mutate"]>[0],
  now: string,
): RunLedgerResult => {
  const { actorId, ids, request, turnText } = input;
  const context = {
    database,
    identity: runLedgerCommandIdentity(actorId, request),
    now,
  };
  switch (request.method) {
    case "run.ledger.create":
      return createRunLedger(context, request, ids);
    case "run.ledger.task.dispatch":
      return dispatchRunLedgerTask(context, request, {
        dispatchId: ids.dispatchId,
        turnText,
      });
    case "run.ledger.task.settle":
      return settleRunLedgerTask(context, request);
  }
};

const readWith = (
  database: DatabaseSync,
  request: ReadRequest,
): RunLedgerResult => {
  switch (request.method) {
    case "run.ledger.list":
      return listRunLedgers(database, request.parameters);
    case "run.ledger.task.list":
      return listRunLedgerTasks(database, request.parameters);
    case "run.ledger.task.show":
      return showRunLedgerTask(database, request.parameters);
  }
};

export const makeRunLedgerStore = (input: StoreInput): RunLedgerStore => ({
  attention: (sessionIds) =>
    Effect.flatMap(DateTime.now, (now) =>
      wrapStoreRead(() =>
        readSessionAttentionFacts(
          input.database,
          sessionIds,
          DateTime.formatIso(now),
        ),
      ),
    ),
  mutate: (mutation) =>
    wrapStoreWrite(input.semaphore, Effect.void, (now) =>
      mutateWith(input.database, mutation, now),
    ),
  read: (request) => wrapStoreRead(() => readWith(input.database, request)),
});
