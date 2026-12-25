import type { PrLink } from "@maiaos/protocol";
import { Clock, DateTime, Effect } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import type { SecretStoreService } from "../secret-store/index.js";

import { GithubReadFailure } from "./checks/index.js";
import {
  type GithubAppClient,
  type GithubClient,
  loadInstallation,
  type PrReading,
} from "./client/index.js";
import type { PrWatcherStore } from "./database-operations.js";
import {
  eventsOf,
  mayWake,
  observationOf,
  type PrEvent,
  type WatchedLink,
} from "./records/index.js";

/**
 * Queues the turn that wakes a Session, under `commandId`, and returns it.
 * The Node's composition sends it as the watcher and resumes or starts a
 * Session that does not run first.
 */
export type PrWake = (input: {
  /** The command of the wake's turn at the Session's revision; see `prWakeCommandId`. */
  readonly commandIdAt: (revision: string) => string;
  readonly linkId: string;
  readonly sessionId: string;
  readonly text: string;
}) => Effect.Effect<string, NodeRuntimeError>;

export type PrWatcherInput = {
  /** Reads a link through a GitHub App Connection; absent where the Node has no secret store for App keys. */
  readonly app?: {
    readonly client: GithubAppClient;
    readonly secrets: SecretStoreService;
  };
  /** Reads a link without a Connection, through the host's `gh` CLI (D-461); absent where the Node composes none. */
  readonly host?: GithubClient;
  readonly store: PrWatcherStore;
  readonly wake: PrWake;
};

export const logged = (event: string) => (error: NodeRuntimeError) =>
  Effect.logWarning(
    `maia.node.${event}`,
    new Map<string, unknown>([["code", error.code]]),
  );

const nowIso = Effect.map(Clock.currentTimeMillis, (milliseconds) =>
  DateTime.formatIso(DateTime.makeUnsafe(milliseconds)),
);

/**
 * What a reading adds. On a watched link, new comments and reviews by
 * authors off the allow-list get the mark skipped, and the rest of the new
 * events become pending wakes of the link's watch trigger, which a turn
 * delivers after the poll. Every event of the reading the allow-list lets
 * through fires the armed `pull_request` triggers on the link, watched or
 * not, each once.
 */
const actOnEvents = (
  input: PrWatcherInput,
  link: PrLink,
  { current, fresh }: Readings,
) =>
  Effect.gen(function* () {
    const { allowedAuthors, linkId, sessionId, watching } = link;
    const wakeable = current.filter((event) => mayWake(event, allowedAuthors));
    const wakes = watching
      ? fresh.filter((event) => wakeable.includes(event))
      : [];
    if (watching)
      yield* input.store.recordPrEvents(
        linkId,
        fresh
          .filter((event) => !wakeable.includes(event))
          .map(({ key, kind }) => ({ key, kind, wake: "skipped" as const })),
      );
    yield* input.store.recordPrWakes(
      { linkId, sessionId },
      { current: wakeable, wakes },
    );
  });

/** The reader of a link: its App installation, or the host's `gh` when it names no Connection. */
const readerOf = (
  input: PrWatcherInput,
  { app }: WatchedLink,
): Effect.Effect<GithubClient, GithubReadFailure | NodeRuntimeError> => {
  const refused = Effect.fail(
    new GithubReadFailure({ reason: "unauthorized" }),
  );
  if (app === undefined)
    return input.host === undefined ? refused : Effect.succeed(input.host);
  if (input.app === undefined) return refused;
  const { client, secrets } = input.app;
  return loadInstallation(secrets, app).pipe(
    Effect.map((installation) => client.forInstallation(installation)),
  );
};

/** Reads the link; `due` asks for the merge queue's timeline too, which a new head also asks for. */
const readLink = (input: PrWatcherInput, watched: WatchedLink, due: boolean) =>
  Effect.gen(function* () {
    const { createdAt, number, repository } = watched.link;
    const reader = yield* readerOf(input, watched);
    const lastHeadSha = watched.lastHead?.headSha;
    return yield* reader.readPullRequest({
      number,
      queue: { due, ...(lastHeadSha === undefined ? {} : { lastHeadSha }) },
      repository,
      since: createdAt,
    });
  });

/** A read that found nothing (`unreadable`), met a rate limit, failed otherwise, or read. */
export type PollOutcome = "failed" | "rate_limited" | "read" | "unreadable";

const outcomeOf = (reason: GithubReadFailure["reason"]): PollOutcome => {
  if (reason === "rate_limited") return "rate_limited";
  return reason === "not_found" || reason === "unauthorized"
    ? "unreadable"
    : "failed";
};

/** A read GitHub refused becomes the link's state, which `pr status` shows. */
const recordRefusal = (
  input: PrWatcherInput,
  link: PrLink,
  { reason }: GithubReadFailure,
): Effect.Effect<PollOutcome> =>
  input.store
    .recordPrObservation(link.linkId, { pollError: reason })
    .pipe(
      Effect.catch(logged("github_poll_record_failed")),
      Effect.as(outcomeOf(reason)),
    );

/** Every event a reading shows, and those of them the link never raised. */
type Readings = {
  readonly current: readonly PrEvent[];
  readonly fresh: readonly PrEvent[];
};

/**
 * Stores what a reading shows and returns its events, with those the link
 * never raised. The head keeps the time the Node first read it; a new head
 * starts it anew.
 */
const recordReading = (
  input: PrWatcherInput,
  { lastHead, link }: WatchedLink,
  reading: PrReading,
) =>
  Effect.gen(function* () {
    const now = yield* nowIso;
    const headSeenAt =
      lastHead?.headSha === reading.headSha ? lastHead.headSeenAt : now;
    const observation = observationOf(reading, {
      headSeenAt,
      observedAt: now,
    });
    yield* input.store.recordPrObservation(link.linkId, { observation });
    const known = yield* input.store.knownPrEvents(link.linkId);
    const current = eventsOf(reading, {
      createdAt: link.createdAt,
      headSeenAt,
      now,
    });
    return {
      current,
      fresh: current.filter(({ key }) => !known.has(key)),
    } satisfies Readings;
  });

/**
 * One link's poll. It finds the link readable again first, so the poll
 * never reads a link unlinked, or under a Connection revoked, after it
 * listed the link. A refused read becomes the link's state; a custody or storage
 * failure, or a link no longer readable, goes to the log. Either way the
 * other links poll on.
 */
export const pollLink = (
  input: PrWatcherInput,
  watched: WatchedLink,
  due: boolean,
): Effect.Effect<PollOutcome> => {
  const { link } = watched;
  return Effect.gen(function* () {
    const current = yield* input.store.readableLink(link.linkId);
    const reading = yield* readLink(input, current, due);
    const readings = yield* recordReading(input, current, reading);
    yield* actOnEvents(input, link, readings);
    return "read" as const;
  }).pipe(
    Effect.catchTag("GithubReadFailure", (failure) =>
      recordRefusal(input, link, failure),
    ),
    Effect.catch((error) =>
      Effect.as(logged("github_poll_failed")(error), "failed" as const),
    ),
    Effect.catchDefect(() =>
      Effect.as(
        Effect.logWarning("maia.node.github_poll_defect"),
        "failed" as const,
      ),
    ),
  );
};
