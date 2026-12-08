import { Cause, Clock, Deferred, Duration, Effect, Ref } from "effect";

import { makeCell, type Watched } from "./cell";

/** One path to the Node that failed: how often in a row, when it tries again and why. */
export type Retrying = {
  /** The tries that failed in a row, 1 and up. */
  readonly attempt: number;
  /** When the next try goes, in epoch milliseconds. */
  readonly nextAt: number;
  /** Why the last try failed, in a sentence a person reads. */
  readonly reason: string;
};

/**
 * How the page's link to its Node stands: connected, reconnecting after
 * failed tries, offline after `OFFLINE_AFTER` of them (it still tries), or
 * signed out because the Node ended the session.
 */
export type ConnectionState =
  | { readonly kind: "authExpired" }
  | { readonly kind: "connected" }
  | { readonly kind: "offline"; readonly reason: string }
  | ({ readonly kind: "reconnecting" } & Retrying);

/** What the page knows of its two paths to the Node. */
export type Phases = {
  /** The check of the session after a 401: absent while none runs, its failed tries between two checks, or `ended` once it proved the session over. */
  readonly check?: "ended" | Retrying;
  /** The Node changes' stream: absent while it delivers or nothing follows it, else its failed tries. */
  readonly feed?: Retrying;
};

/** How a kept stream waits between its tries, and who hears of them. */
export type Tries = {
  /** The stream delivered: its failed tries start over. */
  readonly delivered: Effect.Effect<void>;
  /** The stream stopped: no try waits now. */
  readonly stopped: Effect.Effect<void>;
  /** Waits `wait` before the next try, after `attempt` tries in a row failed, the last with `error`. */
  readonly wait: (
    attempt: number,
    wait: Duration.Duration,
    error: unknown,
  ) => Effect.Effect<void>;
};

export const CONNECTED: ConnectionState = { kind: "connected" };

const AUTH_EXPIRED: ConnectionState = { kind: "authExpired" };

/** The failed tries in a row of the Node changes' stream before the page calls the Node offline: about 15 s of waits. */
export const OFFLINE_AFTER = 5;

export const REFUSED_REASON =
  "The Node did not accept this sign-in; it may be restarting.";

export const TIMED_OUT_REASON = "The Node did not answer in time.";

export const DROPPED_REASON = "The connection to the Node dropped.";

/** The one state the page shows: a check of the session first, then the Node changes' stream. */
export const stateOf = ({ check, feed }: Phases): ConnectionState => {
  if (check === "ended") return AUTH_EXPIRED;
  if (check !== undefined) return { kind: "reconnecting", ...check };
  if (feed === undefined) return CONNECTED;
  return feed.attempt >= OFFLINE_AFTER
    ? { kind: "offline", reason: feed.reason }
    : { kind: "reconnecting", ...feed };
};

/** Why a try of the Node changes' stream failed. */
export const reasonOf = (error: unknown): string =>
  Cause.isTimeoutError(error) ? TIMED_OUT_REASON : DROPPED_REASON;

/** Two states that read the same, so React keeps the one it holds. */
const sameState = (left: ConnectionState, right: ConnectionState) =>
  JSON.stringify(left) === JSON.stringify(right);

/** Phases with the check's phase set to `check`, or left out. */
const withCheck = ({ feed }: Phases, check?: Phases["check"]): Phases => ({
  ...(check === undefined ? {} : { check }),
  ...(feed === undefined ? {} : { feed }),
});

/** Phases with the feed's phase set to `feed`, or left out. */
const withFeed = ({ check }: Phases, feed?: Phases["feed"]): Phases => ({
  ...(check === undefined ? {} : { check }),
  ...(feed === undefined ? {} : { feed }),
});

/** A wait that Retry now cuts short: every wait that runs ends, and the next wait waits again. */
const makeNudge = () => {
  const next = Ref.makeUnsafe(Deferred.makeUnsafe<boolean>());
  return {
    now: Deferred.make<boolean>().pipe(
      Effect.flatMap((fresh) => Ref.getAndSet(next, fresh)),
      Effect.flatMap((waiting) => Deferred.succeed(waiting, true)),
      Effect.asVoid,
    ),
    sleep: (wait: Duration.Duration) =>
      Ref.get(next).pipe(
        Effect.flatMap((nudged) =>
          Effect.raceFirst(Effect.sleep(wait), Deferred.await(nudged)),
        ),
        Effect.asVoid,
      ),
  };
};

/** The connection's own state: what the page shows of its link, and the waits that feed it. */
export type LinkState = {
  /** The check of the session after a 401 ended: `true` when it proved the session over, which shows it expired. */
  readonly checkSettled: (ended: boolean) => Effect.Effect<void>;
  /** The wait between two checks of the session: it shows `reconnecting` until the next check. */
  readonly checkWait: (
    attempt: number,
    wait: Duration.Duration,
  ) => Effect.Effect<void>;
  /** The Node changes' tries: each failure shows `reconnecting`, then `offline`; a delivery clears it. */
  readonly feedTries: Tries;
  /** Ends every wait now, so each path tries the Node at once. */
  readonly retryNow: Effect.Effect<void>;
  /** A sign-in starts over: an expired session no longer shows. */
  readonly signedIn: Effect.Effect<void>;
  readonly state: Watched<ConnectionState>;
};

/** The failed try `attempt`, with its next try `wait` from now. */
const retryingOf = (
  attempt: number,
  wait: Duration.Duration,
  reason: string,
): Effect.Effect<Retrying> =>
  Clock.currentTimeMillis.pipe(
    Effect.map((now) => ({
      attempt,
      nextAt: now + Duration.toMillis(wait),
      reason,
    })),
  );

/** The state cell and its phases: `update` changes the phases and shows the state they make. */
const phasesCell = () => {
  const cell = makeCell<ConnectionState>(CONNECTED, sameState);
  const phases = Ref.makeUnsafe<Phases>({});
  return {
    state: cell,
    update: (change: (current: Phases) => Phases) =>
      Ref.updateAndGet(phases, change).pipe(
        Effect.flatMap((next) =>
          Effect.sync(() => {
            cell.set(stateOf(next));
          }),
        ),
      ),
  };
};

/** The waits of both paths: each shows its failed try, then waits until its time or Retry now. */
const waitsOf = (update: ReturnType<typeof phasesCell>["update"]) => {
  const nudge = makeNudge();
  const shown =
    (set: (current: Phases, retrying: Retrying) => Phases) =>
    (attempt: number, wait: Duration.Duration, reason: string) =>
      retryingOf(attempt, wait, reason).pipe(
        Effect.flatMap((retrying) =>
          update((current) => set(current, retrying)),
        ),
        Effect.andThen(nudge.sleep(wait)),
      );
  return { check: shown(withCheck), feed: shown(withFeed), now: nudge.now };
};

/**
 * The connection's state, owned by the connection: the change feed and the
 * check of the session report their tries, and Retry now ends the wait each
 * one waits.
 */
export const makeLinkState = (): LinkState => {
  const { state, update } = phasesCell();
  const waits = waitsOf(update);
  const clearFeed = update((current) => withFeed(current));
  return {
    checkSettled: (ended) =>
      update((current) => withCheck(current, ended ? "ended" : undefined)),
    checkWait: (attempt, wait) => waits.check(attempt, wait, REFUSED_REASON),
    feedTries: {
      delivered: clearFeed,
      stopped: clearFeed,
      wait: (attempt, wait, error) =>
        waits.feed(attempt, wait, reasonOf(error)),
    },
    retryNow: waits.now,
    signedIn: update((current) =>
      current.check === "ended" ? withCheck(current) : current,
    ),
    state,
  };
};
