import type { DatabaseSync } from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import { Effect, type Semaphore } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import type {
  GithubRequest,
  GithubResult,
  GithubStoreContext,
} from "./contract.js";
import { MAX_HOST_WATCHED_LINKS, MAX_WATCHED_LINKS } from "./policy.js";
import {
  insertEvents,
  linkedSessionsOf,
  type LinkedSessionsQuery,
  listEventKeys,
  listWatchedLinks,
  type RecordedEvent,
  type WatchedLink,
  withinHostCap,
  writeObservation,
} from "./records.js";
import {
  executeGithubStoreRequest,
  replayGithubStoreRequest,
} from "./store.js";

export type GithubDatabaseOperations = {
  /** Operator requests; each runs at the Node's single writer lock. */
  readonly executeGithubRequest: (
    actorId: string,
    request: GithubRequest,
  ) => Effect.Effect<GithubResult, NodeRuntimeError>;
  /** The events a link has acted on, by key. */
  readonly knownPrEvents: (
    linkId: string,
  ) => Effect.Effect<ReadonlySet<string>, NodeRuntimeError>;
  /** The Session linked to each of a repository's pull requests, by number. */
  readonly linkedPrSessions: (
    query: LinkedSessionsQuery,
  ) => Effect.Effect<ReadonlyMap<number, string>, NodeRuntimeError>;
  readonly listWatchedPrLinks: Effect.Effect<
    readonly WatchedLink[],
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
  /** A retried change's first result, before any precondition runs again; none for a new command. */
  readonly replayGithubRequest: (
    actorId: string,
    request: GithubRequest,
  ) => Effect.Effect<GithubResult | undefined, NodeRuntimeError>;
};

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
const watcherWrite = (
  { database, semaphore }: Omit<GithubDatabaseInput, "makeId">,
  write: (now: string) => void,
) =>
  wrapStoreWrite(semaphore, Effect.void, (now) => {
    inImmediateTransaction(database, () => {
      write(now);
    });
  });

/** What the watcher reads and writes: the links it polls, and its readings and event marks. */
const watcherOperations = ({
  database,
  semaphore,
}: Omit<GithubDatabaseInput, "makeId">): Pick<
  GithubDatabaseOperations,
  | "knownPrEvents"
  | "listWatchedPrLinks"
  | "recordPrEvents"
  | "recordPrObservation"
> => ({
  knownPrEvents: (linkId) =>
    wrapStoreWrite(semaphore, Effect.void, () =>
      listEventKeys(database, linkId),
    ),
  listWatchedPrLinks: wrapStoreWrite(semaphore, Effect.void, () =>
    withinHostCap(
      listWatchedLinks(database, MAX_WATCHED_LINKS),
      MAX_HOST_WATCHED_LINKS,
    ),
  ),
  recordPrEvents: (linkId, events) =>
    watcherWrite({ database, semaphore }, (now) => {
      insertEvents(database, { events, linkId, now });
    }),
  recordPrObservation: (linkId, outcome) =>
    watcherWrite({ database, semaphore }, (recordedAt) => {
      writeObservation(database, { linkId, recordedAt }, outcome);
    }),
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
