import {
  GOAL_BUDGET_EXHAUSTED_ERROR_CODE,
  type PrLink,
  SESSION_RESUME_REFUSED_ERROR_CODES,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Clock, DateTime, Duration, Effect, Ref, Schedule } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import type { SecretStoreService } from "../secret-store/index.js";

import { GithubReadFailure } from "./checks/index.js";
import type {
  GithubAppClient,
  GithubClient,
  PrReading,
} from "./client/index.js";
import { loadInstallation } from "./client/index.js";
import {
  MAX_BACKOFF_INTERVALS,
  MAX_UNREADABLE_READS,
  POLL_INTERVAL_SECONDS,
  QUEUE_READ_EVERY_POLLS,
} from "./client/index.js";
import type { PrWatcherStore } from "./database-operations.js";
import type { WatchedLink } from "./records/index.js";
import {
  eventsOf,
  mayWake,
  observationOf,
  type PrEvent,
} from "./records/index.js";
import { type PendingPrWake, prWakeCommandId } from "./wake/index.js";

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

export type PrWatcher = {
  /** Polls every watched pull request now, then again every interval, until interrupted. */
  readonly run: Effect.Effect<never>;
  /** Polls every watched pull request once, then delivers the wakes in flight. */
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

/**
 * The refusals no later poll changes: a host-authority Session takes a
 * person's prompts alone, an archived Session never runs again, and a
 * Session whose goal spent its budget stays stopped until a person sets a
 * new goal. Any other refusal (a full queue, a stop in progress, a revision
 * that moved, a failed write, a missing account) waits for the next poll, so
 * a wake is never lost to a passing state.
 */
const FINAL_REFUSALS: ReadonlySet<string> = new Set([
  GOAL_BUDGET_EXHAUSTED_ERROR_CODE,
  SESSION_RESUME_REFUSED_ERROR_CODES.archived,
  SESSION_ROLE_DENIED_ERROR_CODE,
]);

/**
 * Delivers one batch: finds the turn an earlier send queued, or sends one,
 * then settles the batch with it. A refusal no retry changes (a
 * host-authority Session, an archived one) settles it refused; any other
 * failure leaves it pending for the next poll.
 */
const deliverWake = (input: PrWatcherInput, wake: PendingPrWake) =>
  Effect.gen(function* () {
    const { batchKey, linkId, sessionId, text } = wake;
    const queued = yield* input.store.findPrWakeTurn(wake);
    const wakeTurnId =
      queued ??
      (yield* input.wake({
        commandIdAt: (revision) => prWakeCommandId(batchKey, revision),
        linkId,
        sessionId,
        text,
      }));
    yield* input.store.settlePrWake(wake, { wakeTurnId });
  }).pipe(
    Effect.catch((error) =>
      FINAL_REFUSALS.has(error.code)
        ? input.store
            .settlePrWake(wake, { refusalCode: error.code })
            .pipe(Effect.andThen(logged("github_wake_refused")(error)))
        : logged("github_wake_deferred")(error),
    ),
    Effect.catch(logged("github_wake_failed")),
    Effect.catchDefect(() => Effect.logWarning("maia.node.github_wake_defect")),
  );

/** Delivers every wake in flight, each Session's turns one after another. */
const deliverWakes = (input: PrWatcherInput) =>
  input.store.nextPrWakes.pipe(
    Effect.flatMap((wakes) =>
      Effect.forEach(wakes, (wake) => deliverWake(input, wake), {
        discard: true,
      }),
    ),
    Effect.catch(logged("github_wake_list_failed")),
  );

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
type PollOutcome = "failed" | "rate_limited" | "read" | "unreadable";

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
const pollLink = (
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

/** Each link's polls since the watcher started, which time its timeline reads. */
type PollCounts = Ref.Ref<ReadonlyMap<string, number>>;

/** Whether this poll of the link is due a timeline read: its first, then every fifth; it counts the poll. */
const queueDue = (counts: PollCounts, linkId: string) =>
  Ref.modify(
    counts,
    (known): readonly [boolean, ReadonlyMap<string, number>] => {
      const polls = known.get(linkId) ?? 0;
      return [
        polls % QUEUE_READ_EVERY_POLLS === 0,
        new Map(known).set(linkId, polls + 1),
      ];
    },
  );

/** How long a limited reader rests: its strikes, and the time it may read again. */
type Backoff = { readonly strikes: number; readonly untilMilliseconds: number };
type Backoffs = Ref.Ref<ReadonlyMap<string, Backoff>>;

/** Each App installation and the host's `gh` keep their own rate limit. */
const readerKey = ({ app }: WatchedLink): string =>
  app === undefined ? "host" : `app:${app.connectionId}`;

const restIntervals = (strikes: number): number =>
  Math.min(2 ** strikes, MAX_BACKOFF_INTERVALS);

/** Each link's reads in a row that found nothing or met a refusal. */
type UnreadableCounts = Ref.Ref<ReadonlyMap<string, number>>;

/**
 * Counts an unreadable read of the link, or starts the count over after a
 * reading; any other outcome leaves it. At the bound, the armed
 * `pull_request` triggers on the link fail and the count starts over.
 */
const countUnreadable = (
  input: PrWatcherInput,
  unreadable: UnreadableCounts,
  {
    linkId,
    outcome,
  }: { readonly linkId: string; readonly outcome: PollOutcome },
) =>
  Effect.gen(function* () {
    if (outcome !== "read" && outcome !== "unreadable") return;
    const reached = yield* Ref.modify(
      unreadable,
      (known): readonly [boolean, ReadonlyMap<string, number>] => {
        const next = new Map(known);
        const count = outcome === "read" ? 0 : (known.get(linkId) ?? 0) + 1;
        if (count === 0 || count >= MAX_UNREADABLE_READS) next.delete(linkId);
        else next.set(linkId, count);
        return [count >= MAX_UNREADABLE_READS, next];
      },
    );
    if (reached)
      yield* input.store
        .failPullRequestTriggers(linkId)
        .pipe(Effect.catch(logged("github_trigger_fail_failed")));
  });

/** What the watcher keeps between polls. */
type PollState = {
  readonly backoffs: Backoffs;
  readonly counts: PollCounts;
  readonly unreadable: UnreadableCounts;
};

/**
 * Skips the link while its reader rests. A limited read doubles the rest, up
 * to the bound; a reading ends it.
 */
const pollUnlessResting = (
  input: PrWatcherInput,
  state: PollState,
  watched: WatchedLink,
) =>
  Effect.gen(function* () {
    const { backoffs, counts, unreadable } = state;
    const key = readerKey(watched);
    const now = yield* Clock.currentTimeMillis;
    const resting = (yield* Ref.get(backoffs)).get(key);
    if (resting !== undefined && now < resting.untilMilliseconds) return;
    const { linkId } = watched.link;
    const due = yield* queueDue(counts, linkId);
    const outcome = yield* pollLink(input, watched, due);
    yield* countUnreadable(input, unreadable, { linkId, outcome });
    if (outcome === "failed" || outcome === "unreadable") return;
    yield* Ref.update(backoffs, (known) => {
      const next = new Map(known);
      if (outcome === "read") next.delete(key);
      else {
        const strikes = (known.get(key)?.strikes ?? 0) + 1;
        next.set(key, {
          strikes,
          untilMilliseconds:
            now + restIntervals(strikes) * POLL_INTERVAL_SECONDS * 1000,
        });
      }
      return next;
    });
  });

/** What the watcher keeps between polls: each reader's rest, each link's poll count and its unreadable reads in a row. */
const makePollState: Effect.Effect<PollState> = Effect.all({
  backoffs: Ref.make<ReadonlyMap<string, Backoff>>(new Map()),
  counts: Ref.make<ReadonlyMap<string, number>>(new Map()),
  unreadable: Ref.make<ReadonlyMap<string, number>>(new Map()),
});

export const makePrWatcher = (
  input: PrWatcherInput,
): Effect.Effect<PrWatcher> =>
  Effect.map(makePollState, (state) => {
    const tick = input.store.listWatchedPrLinks.pipe(
      Effect.flatMap((links) =>
        Effect.forEach(
          links,
          (watched) => pollUnlessResting(input, state, watched),
          { discard: true },
        ),
      ),
      Effect.catch(logged("github_poll_list_failed")),
      Effect.andThen(deliverWakes(input)),
    );
    return {
      run: tick.pipe(
        Effect.repeat(Schedule.spaced(Duration.seconds(POLL_INTERVAL_SECONDS))),
        Effect.andThen(Effect.never),
      ),
      tick,
    };
  });

/** Runs the watcher for the life of the caller's scope. */
export const startPrWatcher = (input: PrWatcherInput) =>
  makePrWatcher(input).pipe(
    Effect.flatMap((watcher) => Effect.forkScoped(watcher.run)),
  );
