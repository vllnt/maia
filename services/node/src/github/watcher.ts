import type { PrLink } from "@maiaos/protocol";
import { Clock, DateTime, Duration, Effect, Schedule } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import {
  githubKeyRef,
  type SecretStoreService,
} from "../secret-store/index.js";

import type { GithubClient } from "./client.js";
import type { GithubDatabaseOperations } from "./database-operations.js";
import {
  eventsOf,
  mayWake,
  observationOf,
  type PrEvent,
  wakeTurn,
} from "./events.js";
import { loadAppKey } from "./key.js";
import { POLL_INTERVAL_SECONDS } from "./policy.js";
import type { WatchedLink } from "./records.js";

/** The turn that wakes a Session; the Node's composition sends it as the watcher. */
export type PrWake = (input: {
  /** Names the events, so a retried wake is one wake. */
  readonly eventKeys: readonly string[];
  readonly linkId: string;
  readonly sessionId: string;
  readonly text: string;
}) => Effect.Effect<"delivered" | "not_running", NodeRuntimeError>;

export type PrWatcherInput = {
  readonly client: GithubClient;
  readonly secrets: SecretStoreService;
  readonly store: Pick<
    GithubDatabaseOperations,
    | "knownPrEvents"
    | "listWatchedPrLinks"
    | "recordPrEvents"
    | "recordPrObservation"
  >;
  readonly wake: PrWake;
};

export type PrWatcher = {
  /** Polls every watched pull request now, then again every interval, until interrupted. */
  readonly run: Effect.Effect<never>;
  /** Polls every watched pull request once. */
  readonly tick: Effect.Effect<void>;
};

const logged = (event: string) => (error: NodeRuntimeError) =>
  Effect.logWarning(
    `maia.node.${event}`,
    new Map<string, unknown>([["code", error.code]]),
  );

const nowIso = Effect.map(Clock.currentTimeMillis, (milliseconds) =>
  DateTime.formatIso(DateTime.makeUnsafe(milliseconds)),
);

const rows = (events: readonly PrEvent[], wake: "delivered" | "skipped") =>
  events.map(({ key, kind }) => ({ key, kind, wake }));

/**
 * What a reading adds. Comments by authors off the allow-list get the mark
 * skipped. The rest wake the Session in one turn, and a delivered turn alone
 * marks them done, so a Session that does not run hears them on a later poll.
 * A crash between the send and the mark can wake twice, never zero times.
 */
const actOnEvents = (
  input: PrWatcherInput,
  link: PrLink,
  fresh: readonly PrEvent[],
) =>
  Effect.gen(function* () {
    const { allowedAuthors, linkId, sessionId } = link;
    const wakeable = fresh.filter((event) => mayWake(event, allowedAuthors));
    yield* input.store.recordPrEvents(
      linkId,
      rows(
        fresh.filter((event) => !wakeable.includes(event)),
        "skipped",
      ),
    );
    if (wakeable.length === 0) return;
    const { events, text } = wakeTurn(link, wakeable);
    const eventKeys = events.map(({ key }) => key);
    const outcome = yield* input.wake({ eventKeys, linkId, sessionId, text });
    if (outcome === "delivered")
      yield* input.store.recordPrEvents(linkId, rows(events, "delivered"));
  });

const readLink = (input: PrWatcherInput, watched: WatchedLink) =>
  Effect.gen(function* () {
    const { appId, installationId, link } = watched;
    const { connectionId, createdAt, number, repository } = link;
    const stored = yield* input.secrets.get(githubKeyRef(connectionId));
    const key = yield* loadAppKey(stored);
    return yield* input.client.readPullRequest({
      appId,
      connectionId,
      installationId,
      key,
      number,
      repository,
      since: createdAt,
    });
  });

/**
 * A read that GitHub refused becomes the link's state, which `pr status`
 * shows; a custody or storage failure goes to the log. Either way the other
 * links poll on.
 */
const pollLink = (input: PrWatcherInput, watched: WatchedLink) => {
  const { link } = watched;
  return Effect.gen(function* () {
    const reading = yield* readLink(input, watched);
    const observation = observationOf(reading, yield* nowIso);
    yield* input.store.recordPrObservation(link.linkId, { observation });
    const known = yield* input.store.knownPrEvents(link.linkId);
    const fresh = eventsOf(reading, link).filter(({ key }) => !known.has(key));
    yield* actOnEvents(input, link, fresh);
  }).pipe(
    Effect.catchTag("GithubReadFailure", ({ reason }) =>
      input.store
        .recordPrObservation(link.linkId, { pollError: reason })
        .pipe(Effect.catch(logged("github_poll_record_failed"))),
    ),
    Effect.catch(logged("github_poll_failed")),
    Effect.catchDefect(() => Effect.logWarning("maia.node.github_poll_defect")),
  );
};

export const makePrWatcher = (input: PrWatcherInput): PrWatcher => {
  const tick = input.store.listWatchedPrLinks.pipe(
    Effect.flatMap((links) =>
      Effect.forEach(links, (watched) => pollLink(input, watched), {
        discard: true,
      }),
    ),
    Effect.catch(logged("github_poll_list_failed")),
  );
  return {
    run: tick.pipe(
      Effect.repeat(Schedule.spaced(Duration.seconds(POLL_INTERVAL_SECONDS))),
      Effect.andThen(Effect.never),
    ),
    tick,
  };
};

/** Runs the watcher for the life of the caller's scope. */
export const startPrWatcher = (input: PrWatcherInput) =>
  Effect.forkScoped(makePrWatcher(input).run);
