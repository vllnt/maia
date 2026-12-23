import type { DatabaseSync } from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import { Effect, type Semaphore } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import {
  claimRerun,
  type PrChecksStore,
  recordRerun,
  refuseRerun,
  replayRerun,
  rerunClaim,
  rerunCount,
} from "./checks/index.js";
import type {
  GithubRequest,
  GithubResult,
  GithubStoreContext,
} from "./records/index.js";
import {
  PR_EVENT_TOPICS,
  type PrEvent,
  wakeLine,
  writtenAtOf,
} from "./records/index.js";
import {
  insertEvents,
  isPrLinkRecordable,
  linkedSessionsOf,
  type LinkedSessionsQuery,
  listEventKeys,
  reconcileBoardOf,
  type RecordedEvent,
  requireReadableLink,
  signalPrStatus,
  type WatchedLink,
  writeObservation,
} from "./records/index.js";
import {
  executeGithubStoreRequest,
  replayGithubStoreRequest,
} from "./records/index.js";
import {
  assignPrWakeBatches,
  endPullRequestTriggers,
  findPrWakeTurn,
  listFiredKeys,
  listPendingPrWakes,
  type PendingPrWake,
  type PrWakeOutcome,
  recordPrWakes,
  recordPullRequestTriggerFires,
  refuseUnwatchedPrWakes,
  reviveUnreadPrWakes,
  settlePrWake,
} from "./wake/index.js";

export type GithubDatabaseOperations = PrChecksStore<WatchedLink> & {
  /** Operator requests; each runs at the Node's single writer lock. */
  readonly executeGithubRequest: (
    actorId: string,
    request: GithubRequest,
  ) => Effect.Effect<GithubResult, NodeRuntimeError>;
  /** Fails every armed `pull_request` trigger on a link the Node can no longer read. */
  readonly failPullRequestTriggers: (
    linkId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** The turn a pending wake's command already queued, if a send got that far. */
  readonly findPrWakeTurn: (
    wake: PendingPrWake,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
  /** The events a link has acted on, by key: skipped, or fired to wake its Session. */
  readonly knownPrEvents: (
    linkId: string,
  ) => Effect.Effect<ReadonlySet<string>, NodeRuntimeError>;
  /** The Session linked to each of a repository's pull requests, by number. */
  readonly linkedPrSessions: (
    query: LinkedSessionsQuery,
  ) => Effect.Effect<ReadonlyMap<number, string>, NodeRuntimeError>;
  /**
   * The links one poll reads, after it settles every delegated task against
   * them, so a change that moved them outside a link, a watch or a reading
   * (a trigger, a revoked Connection, an archived Project) settles within a
   * poll.
   */
  readonly listWatchedPrLinks: Effect.Effect<
    readonly WatchedLink[],
    NodeRuntimeError
  >;
  /**
   * Revives wakes whose turn the queue ended unread, refuses those of links
   * no longer watched, names the next batch of each link's pending wakes,
   * and returns every batch in flight.
   */
  readonly nextPrWakes: Effect.Effect<
    readonly PendingPrWake[],
    NodeRuntimeError
  >;
  readonly recordPrEvents: (
    linkId: string,
    events: readonly RecordedEvent[],
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly recordPrObservation: (
    linkId: string,
    outcome: Parameters<typeof writeObservation>[2],
  ) => Effect.Effect<void, NodeRuntimeError>;
  /**
   * In one transaction: records `wakes`, the new events that wake the
   * link's Session, as pending fires of its watch trigger, and fires the
   * armed `pull_request` triggers on the link for every event the reading
   * shows that may wake, `current`.
   */
  readonly recordPrWakes: (
    link: { readonly linkId: string; readonly sessionId: string },
    events: {
      readonly current: readonly PrEvent[];
      readonly wakes: readonly PrEvent[];
    },
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** A retried change's first result, before any precondition runs again; none for a new command. */
  readonly replayGithubRequest: (
    actorId: string,
    request: GithubRequest,
  ) => Effect.Effect<GithubResult | undefined, NodeRuntimeError>;
  /** Settles a pending wake: delivered with its turn, or refused with a code no retry changes. */
  readonly settlePrWake: (
    wake: PendingPrWake,
    outcome: PrWakeOutcome,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

/** What the watcher reads and writes. */
export type PrWatcherStore = Pick<
  GithubDatabaseOperations,
  | "failPullRequestTriggers"
  | "findPrWakeTurn"
  | "knownPrEvents"
  | "listWatchedPrLinks"
  | "nextPrWakes"
  | "readableLink"
  | "recordPrEvents"
  | "recordPrObservation"
  | "recordPrWakes"
  | "settlePrWake"
>;

export type GithubDatabaseInput = {
  readonly database: DatabaseSync;
  /** The unique part of the record id a request may create; tests fix it. */
  readonly makeId?: Effect.Effect<string>;
  readonly semaphore: Semaphore.Semaphore;
};

const newIdSuffix = Effect.gen(function* () {
  const crypto = yield* SecureRandom.SecureRandom;
  return (yield* Effect.orDie(crypto.uuidV4())).replaceAll("-", "");
}).pipe(Effect.provide(NodeCrypto.layer));

const writeRequest = (
  semaphore: Semaphore.Semaphore,
  context: Omit<GithubStoreContext, "now">,
  request: GithubRequest,
) =>
  wrapStoreWrite(semaphore, Effect.void, (now) =>
    executeGithubStoreRequest({ ...context, now }, request),
  );

/** One of the watcher's writes at the writer lock, in one transaction with the change record it appends. */
const watcherWrite = <TValue>(
  { database, semaphore }: Omit<GithubDatabaseInput, "makeId">,
  write: (now: string) => TValue,
) =>
  wrapStoreWrite(semaphore, Effect.void, (now) =>
    inImmediateTransaction(database, () => write(now)),
  );

/** Records a poll result at the writer lock while the link is still readable and its Project not archived. */
const writePollResult = (
  input: Omit<GithubDatabaseInput, "makeId">,
  linkId: string,
  write: (now: string) => void,
) =>
  watcherWrite(input, (now) => {
    if (isPrLinkRecordable(input.database, linkId)) write(now);
  });

/**
 * In the caller's transaction: revives the wakes whose turn the queue ended
 * unread, refuses those of links no longer watched, signals each Session
 * whose wake counts moved, names the next batches and lists those in flight.
 */
const nextWakes = (database: DatabaseSync, recordedAt: string) => {
  [
    ...reviveUnreadPrWakes(database, recordedAt),
    ...refuseUnwatchedPrWakes(database, recordedAt),
  ].forEach(({ linkId, sessionId }) => {
    signalPrStatus(database, { linkId, recordedAt, sessionId });
  });
  assignPrWakeBatches(database);
  return listPendingPrWakes(database);
};

/** A reading's events under the topics a `pull_request` trigger names. */
const triggerEventsOf = (events: readonly PrEvent[]) =>
  events.map((event) => {
    const writtenAt = writtenAtOf(event);
    return {
      key: event.key,
      topic: PR_EVENT_TOPICS[event.kind],
      ...(writtenAt === undefined ? {} : { writtenAt }),
    };
  });

/** The watcher's fires: its default wakes and the armed `pull_request` triggers, which it also fails. */
const fireOperations = ({
  database,
  semaphore,
}: Omit<GithubDatabaseInput, "makeId">): Pick<
  GithubDatabaseOperations,
  "failPullRequestTriggers" | "recordPrWakes"
> => ({
  failPullRequestTriggers: (linkId) =>
    writePollResult({ database, semaphore }, linkId, (recordedAt) => {
      endPullRequestTriggers(database, {
        linkId,
        reason: "target_unreadable",
        recordedAt,
      });
    }),
  recordPrWakes: ({ linkId, sessionId }, { current, wakes }) =>
    writePollResult({ database, semaphore }, linkId, (now) => {
      const lined = wakes.map((event) => ({ ...event, line: wakeLine(event) }));
      if (recordPrWakes(database, { events: lined, linkId, now, sessionId }))
        signalPrStatus(database, { linkId, recordedAt: now, sessionId });
      recordPullRequestTriggerFires(database, {
        events: triggerEventsOf(current),
        linkId,
        recordedAt: now,
      });
    }),
});

/** The watcher's wake fires: recorded, batched, matched to a queued turn and settled. */
const wakeOperations = ({
  database,
  semaphore,
}: Omit<GithubDatabaseInput, "makeId">): Pick<
  GithubDatabaseOperations,
  | "failPullRequestTriggers"
  | "findPrWakeTurn"
  | "nextPrWakes"
  | "recordPrWakes"
  | "settlePrWake"
> => ({
  ...fireOperations({ database, semaphore }),
  findPrWakeTurn: (wake) => wrapStoreRead(() => findPrWakeTurn(database, wake)),
  nextPrWakes: watcherWrite({ database, semaphore }, (recordedAt) =>
    nextWakes(database, recordedAt),
  ),
  settlePrWake: ({ batchKey, linkId, sessionId }, outcome) =>
    watcherWrite({ database, semaphore }, (recordedAt) => {
      if (settlePrWake(database, { batchKey, outcome, recordedAt }))
        signalPrStatus(database, { linkId, recordedAt, sessionId });
    }),
});

/** What the watcher reads and writes: the links it polls, and its readings and event marks. */
const watcherOperations = ({
  database,
  semaphore,
}: Omit<GithubDatabaseInput, "makeId">): PrWatcherStore => ({
  ...wakeOperations({ database, semaphore }),
  knownPrEvents: (linkId) =>
    wrapStoreWrite(
      semaphore,
      Effect.void,
      () =>
        new Set([
          ...listEventKeys(database, linkId),
          ...listFiredKeys(database, linkId),
        ]),
    ),
  listWatchedPrLinks: watcherWrite({ database, semaphore }, (at) =>
    reconcileBoardOf(database, { at }),
  ),
  readableLink: (linkId) =>
    wrapStoreRead(() => requireReadableLink(database, linkId)),
  recordPrEvents: (linkId, events) =>
    writePollResult({ database, semaphore }, linkId, (now) => {
      insertEvents(database, { events, linkId, now });
    }),
  recordPrObservation: (linkId, outcome) =>
    writePollResult({ database, semaphore }, linkId, (recordedAt) => {
      writeObservation(database, { linkId, recordedAt }, outcome);
    }),
});

/** The rerun records: a claim before the code host, then its receipt. */
const rerunOperations = ({
  database,
  semaphore,
}: Omit<GithubDatabaseInput, "makeId">): Omit<
  PrChecksStore,
  "readableLink"
> => ({
  claimRerun: (actorId, parameters, { head, jobs }) =>
    wrapStoreWrite(semaphore, Effect.void, (now) => {
      claimRerun(database, { actorId, head, jobs, now, parameters });
    }),
  recordRerun: (actorId, parameters, done) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      recordRerun(database, { actorId, done, now, parameters }),
    ),
  refuseRerun: (actorId, commandId) =>
    wrapStoreWrite(semaphore, Effect.void, (now) => {
      refuseRerun(database, { actorId, commandId, now });
    }),
  replayRerun: (actorId, parameters) =>
    wrapStoreRead(() => replayRerun(database, actorId, parameters)),
  rerunClaim: (actorId, commandId) =>
    wrapStoreRead(() => rerunClaim(database, actorId, commandId)),
  rerunCount: (head) => wrapStoreRead(() => rerunCount(database, head)),
});

/**
 * GitHub storage over the Node's one connection. Operator changes journal a
 * receipt; the watcher's readings and event marks are the Node's own state
 * and take the same lock without one. Each commits with the change record
 * of the Session whose `pr.status` it moved.
 */
export const makeGithubDatabaseOperations = ({
  database,
  makeId = newIdSuffix,
  semaphore,
}: GithubDatabaseInput): GithubDatabaseOperations => ({
  ...watcherOperations({ database, semaphore }),
  ...rerunOperations({ database, semaphore }),
  executeGithubRequest: (actorId, request) =>
    Effect.flatMap(makeId, (suffix) =>
      writeRequest(
        semaphore,
        { actorId, database, newId: (prefix) => `${prefix}_${suffix}` },
        request,
      ),
    ),
  linkedPrSessions: (query) =>
    wrapStoreRead(() => linkedSessionsOf(database, query)),
  replayGithubRequest: (actorId, request) =>
    wrapStoreWrite(semaphore, Effect.void, () =>
      replayGithubStoreRequest({ actorId, database }, request),
    ),
});
