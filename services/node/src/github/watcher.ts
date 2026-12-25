import {
  GOAL_BUDGET_EXHAUSTED_ERROR_CODE,
  SESSION_RESUME_REFUSED_ERROR_CODES,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Clock, Duration, Effect, Ref, Schedule } from "effect";

import {
  MAX_BACKOFF_INTERVALS,
  MAX_UNREADABLE_READS,
  POLL_INTERVAL_SECONDS,
  QUEUE_READ_EVERY_POLLS,
} from "./client/index.js";
import {
  logged,
  pollLink,
  type PollOutcome,
  type PrWatcherInput,
} from "./link-poll.js";
import type { WatchedLink } from "./records/index.js";
import { type PendingPrWake, prWakeCommandId } from "./wake/index.js";
export { type PrWake, type PrWatcherInput } from "./link-poll.js";

export type PrWatcher = {
  /** Polls every watched pull request now, then again every interval, until interrupted. */
  readonly run: Effect.Effect<never>;
  /** Polls every watched pull request once, then delivers the wakes in flight. */
  readonly tick: Effect.Effect<void>;
};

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
