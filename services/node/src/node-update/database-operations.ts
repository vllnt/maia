import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { DateTime, Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  type PersistedCommandResult,
  wrapStoreWriteAtLock,
} from "../storage/journal/index.js";

import {
  type ApplyConfirmation,
  applyReceipt,
  type PauseCommand,
  pauseReceipt,
  type PolicyCommand,
  policyReceipt,
  previewApply,
  previewRollback,
  readPolicyRevision,
  readUpdateRevision,
  type Receipt,
  type RollbackConfirmation,
  rollbackReceipt,
} from "./store.js";

const persisted = <TValue>(body: () => TValue) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The update receipt could not be persisted.",
      ),
    try: body,
  });

/**
 * One permit covers the receipt lookup, the caller's `apply` and the commit,
 * so no other write to the Node's journal interleaves. A retry that finds its
 * receipt applies nothing; a new request applies, then commits.
 */
const recorderOf =
  (
    database: DatabaseSync,
    semaphore: Semaphore.Semaphore,
    proofKey: Uint8Array,
  ) =>
  <TError, TContext>(
    actorId: string,
    receipt: Receipt,
    apply: Effect.Effect<void, TError, TContext>,
  ): Effect.Effect<
    PersistedCommandResult,
    NodeRuntimeError | TError,
    TContext
  > =>
    semaphore.withPermit(
      Effect.gen(function* () {
        const clock = yield* Effect.clockWith(Effect.succeed);
        const sampleNow = () =>
          DateTime.formatIso(
            DateTime.makeUnsafe(clock.currentTimeMillisUnsafe()),
          );
        const context = { actorId, database, proofKey, sampleNow };
        const prior = yield* persisted(() => receipt.find(context));
        if (prior !== undefined) return prior;
        yield* apply;
        return yield* persisted(() => receipt.commit(context));
      }),
    );

/** The policy's revision and receipts, on a stream of their own beside the pause's. */
const policyOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  recorded: ReturnType<typeof recorderOf>,
) => ({
  readNodeUpdatePolicyRevision: wrapStoreWriteAtLock(
    semaphore,
    Effect.void,
    () => readPolicyRevision(database),
  ),
  recordNodeUpdatePolicy: <TError, TContext>(
    actorId: string,
    command: PolicyCommand,
    apply: Effect.Effect<void, TError, TContext>,
  ) => recorded(actorId, policyReceipt(command), apply),
});

/** The two previews, which sign a proof with the wrapper's key. */
const previewOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  proofKey: Uint8Array,
) => ({
  previewNodeUpdateApply: (
    actorId: string,
    input: Parameters<typeof previewApply>[1],
  ) =>
    wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
      previewApply({ actorId, database, proofKey, sampleNow }, input),
    ),
  previewNodeUpdateRollback: (
    actorId: string,
    input: Parameters<typeof previewRollback>[1],
  ) =>
    wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
      previewRollback({ actorId, database, proofKey, sampleNow }, input),
    ),
});

/** Update requests share the Node's single writer, so a read sees each committed change. */
export const makeNodeUpdateDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) => {
  // Each Node holds one wrapper: a second would mint its own key and retire this one's proofs.
  const proofKey = randomBytes(32);
  const recorded = recorderOf(database, semaphore, proofKey);
  return {
    ...previewOperations(database, semaphore, proofKey),
    ...policyOperations(database, semaphore, recorded),
    readNodeUpdateRevision: wrapStoreWriteAtLock(semaphore, Effect.void, () =>
      readUpdateRevision(database),
    ),
    recordNodeUpdateApply: <TError, TContext>(
      actorId: string,
      request: ApplyConfirmation,
      apply: Effect.Effect<void, TError, TContext>,
    ) => recorded(actorId, applyReceipt(request), apply),
    recordNodeUpdatePause: <TError, TContext>(
      actorId: string,
      command: PauseCommand,
      apply: Effect.Effect<void, TError, TContext>,
    ) => recorded(actorId, pauseReceipt(command), apply),
    recordNodeUpdateRollback: <TError, TContext>(
      actorId: string,
      request: RollbackConfirmation,
      apply: Effect.Effect<void, TError, TContext>,
    ) => recorded(actorId, rollbackReceipt(request), apply),
  };
};

export type NodeUpdateDatabaseOperations = ReturnType<
  typeof makeNodeUpdateDatabaseOperations
>;
