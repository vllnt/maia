import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import { makeJournalReader, readJournalNodeId } from "../events/index.js";
import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreWriteAtLock } from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import type { WebhooksRequest, WebhooksResult } from "./contract.js";
import { fenceOf, type IngestStore, isHookActive } from "./engine/index.js";
import {
  appendAdmissionRefused,
  appendMemoryChanged,
  appendNodeStarted,
  appendNodeStopping,
  appendUpdateDone,
  type MemoryChange,
} from "./lifecycle.js";
import { executeWebhooksStoreRequest } from "./store.js";

/** One refusal per scope and minute reaches the journal, so a refused flood adds one row. */
const REFUSAL_WINDOW_MILLISECONDS = 60_000;

type LifecycleOperations = Pick<
  WebhooksDatabaseOperations,
  | "recordAdmissionRefused"
  | "recordMemoryChanged"
  | "recordNodeStarted"
  | "recordNodeStopping"
  | "recordUpdateDone"
>;

export type WebhooksDatabaseOperations = {
  readonly executeWebhooksRequest: (
    actorId: string,
    request: WebhooksRequest,
  ) => Effect.Effect<WebhooksResult, NodeRuntimeError>;
  /** Journals `admission.refused` in its own transaction, after the refused command rolled back. */
  readonly recordAdmissionRefused: (input: {
    readonly reasonClass: string;
    readonly scope: string;
    readonly sessionId?: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  /** Journals `node.memory.changed`; the caller reports each level change once. */
  readonly recordMemoryChanged: (
    input: MemoryChange,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Journals `node.started` with how the previous run ended. */
  readonly recordNodeStarted: Effect.Effect<void, NodeRuntimeError>;
  readonly recordNodeStopping: (
    reason: "stop",
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Journals `update.done` once for the update; false when the journal already holds it. */
  readonly recordUpdateDone: (input: {
    readonly to: string;
    readonly updateId: string;
  }) => Effect.Effect<boolean, NodeRuntimeError>;
};

/**
 * Passes one refusal per scope and window. A refusal inside the window is
 * counted, and the next one that passes reports the count it merged.
 */
export const makeRefusalLimiter = () => {
  const last = new Map<string, number>();
  const dropped = new Map<string, number>();
  return (
    scope: string,
    recordedAt: string,
  ): undefined | { readonly droppedSinceLast?: number } => {
    const at = Date.parse(recordedAt);
    const before = last.get(scope);
    if (before !== undefined && at - before < REFUSAL_WINDOW_MILLISECONDS) {
      dropped.set(scope, (dropped.get(scope) ?? 0) + 1);
      return undefined;
    }
    last.set(scope, at);
    const merged = dropped.get(scope);
    dropped.delete(scope);
    return merged === undefined ? {} : { droppedSinceLast: merged };
  };
};

const makeAtLock =
  (database: DatabaseSync, semaphore: Semaphore.Semaphore) =>
  <TValue>(body: (database: DatabaseSync, recordedAt: string) => TValue) =>
    wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
      inImmediateTransaction(database, () => body(database, sampleNow())),
    );

const makeLifecycleOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): LifecycleOperations => {
  const atLock = makeAtLock(database, semaphore);
  const limit = makeRefusalLimiter();
  return {
    recordAdmissionRefused: (input) =>
      atLock((db, recordedAt) => {
        const verdict = limit(input.scope, recordedAt);
        if (verdict === undefined) return;
        appendAdmissionRefused(db, { ...input, ...verdict, recordedAt });
      }),
    recordMemoryChanged: (input) =>
      atLock((db, recordedAt) => {
        appendMemoryChanged(db, { ...input, recordedAt });
      }),
    recordNodeStarted: atLock(appendNodeStarted),
    recordNodeStopping: (reason) =>
      atLock((db, recordedAt) => {
        appendNodeStopping(db, { reason, recordedAt });
      }),
    recordUpdateDone: (input) =>
      atLock((db, recordedAt) =>
        appendUpdateDone(db, { ...input, recordedAt }),
      ),
  };
};

/** Webhook requests share the Node's single writer, so a read sees each committed change. */
export const makeWebhooksDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): WebhooksDatabaseOperations => {
  // Each Node holds one wrapper: a second would mint its own key and retire this one's proofs.
  const proofKey = randomBytes(32);
  return {
    ...makeLifecycleOperations(database, semaphore),
    executeWebhooksRequest: (actorId, request) =>
      wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
        executeWebhooksStoreRequest(
          { actorId, database, proofKey, randomBytes, sampleNow },
          request,
        ),
      ).pipe(
        // A removal returns after its hook's running sends have ended.
        Effect.tap(() =>
          fenceOf(database).drainInactive((webhookId) =>
            isHookActive(database, webhookId),
          ),
        ),
      ),
  };
};

/** What the delivery engine reads and writes: the Node's writer, its database and the journal. */
export type WebhookEngineStore = IngestStore & {
  readonly database: DatabaseSync;
  readonly nodeId: string;
};

/** The engine reads the source events that hooks project, which the public reader hides. */
export const makeWebhookEngineStore = (input: {
  readonly database: DatabaseSync;
  readonly key: Effect.Effect<Buffer, NodeRuntimeError>;
  readonly readSession: IngestStore["readSession"];
  readonly semaphore: Semaphore.Semaphore;
  readonly sourceKinds: ReadonlySet<string>;
}): WebhookEngineStore => ({
  atLock: (body) =>
    wrapStoreWriteAtLock(input.semaphore, Effect.void, (sampleNow) =>
      inImmediateTransaction(input.database, () =>
        body(input.database, sampleNow()),
      ),
    ),
  database: input.database,
  // Read on use: a database that lacks the journal tables builds this store too.
  get nodeId() {
    return readJournalNodeId(input.database);
  },
  reader: makeJournalReader({
    database: input.database,
    key: input.key,
    visibleKinds: () => input.sourceKinds,
  }),
  readSession: input.readSession,
});
