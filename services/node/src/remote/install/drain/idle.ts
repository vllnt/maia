import { Duration, Effect, Ref, Schedule } from "effect";

import {
  hasPendingTurn,
  RUNNING_SESSION_STATES as RUNNING_STATES,
  TRANSITIONAL_SESSION_STATES as TRANSITIONAL_STATES,
} from "../../../node-update/idle/index.js";
import { RemoteInstallError } from "../step/index.js";

import {
  asDrainFailure,
  collectIds,
  type DrainClient,
  drainFailure,
  PAGE,
  withCursor,
} from "./client.js";

const SESSION_READS = 8;

/**
 * A request to restart a Node that stays busy. The drain skips the idle wait,
 * places its holds, gives running turns the settle wait and then goes ahead
 * whatever is still busy; `cut` then holds the count of busy Sessions.
 */
export type BusyRestart = { readonly cut: Ref.Ref<number> };

export type DrainOptions = {
  /** Restarts the Node while Sessions are still busy, once the holds and the settle wait are through. */
  readonly busyRestart?: BusyRestart;
  /**
   * How long to wait for the Node to have no busy Session before the drain
   * places a hold. Zero defers the update at the first busy check.
   */
  readonly idleWait: Duration.Duration;
  readonly poll: Duration.Duration;
  readonly wait: Duration.Duration;
};

/**
 * How often the idle wait checks the Node. Every check opens bridge
 * connections, one SSH session each, so 15 seconds keeps a 10-minute wait to
 * about 40 checks while a Session that ends is still noticed within 15
 * seconds.
 */
export const IDLE_POLL = Duration.seconds(15);

/**
 * No idle wait: a busy Node defers the update at the first check, as an
 * install run by hand does. A Node that is idle then waits at most 30
 * seconds, checking every 5 seconds, for a Session that was starting or
 * stopping to settle; work that runs longer defers the update.
 */
export const DEFAULT_DRAIN: DrainOptions = {
  idleWait: Duration.zero,
  poll: Duration.seconds(5),
  wait: Duration.seconds(30),
};

class StillBusy {
  readonly _tag = "StillBusy";
  constructor(readonly count: number) {}
}

const sessionsIn = (
  client: DrainClient,
  states: DrainSessionStates,
  cursor?: string,
) =>
  Effect.suspend(() =>
    client.listSessions(
      { ...withCursor(cursor), limit: PAGE, states },
      { messageId: `update-busy-${states.join("-")}-${cursor ?? "first"}` },
    ),
  );

type DrainSessionStates = Parameters<DrainClient["listSessions"]>[0]["states"];

/** Running Sessions with an active or queued turn. */
const withTurns = (client: DrainClient, ids: readonly string[]) =>
  Effect.forEach(
    ids,
    (sessionId) =>
      Effect.suspend(() =>
        client.listTurnQueue(
          { sessionId },
          { messageId: `update-turns-${sessionId}` },
        ),
      ).pipe(Effect.map(hasPendingTurn)),
    { concurrency: SESSION_READS },
  ).pipe(Effect.map((busy) => busy.filter(Boolean).length));

const busyCount = (client: DrainClient) =>
  Effect.gen(function* () {
    const stuck = yield* sessionsIn(client, TRANSITIONAL_STATES);
    if (stuck.items.length > 0) return stuck.items.length;
    const running = yield* collectIds((cursor) =>
      sessionsIn(client, RUNNING_STATES, cursor),
    );
    return yield* withTurns(client, running);
  }).pipe(
    Effect.mapError(asDrainFailure("The Node did not list its Sessions.")),
    Effect.flatMap((count) =>
      count === 0 ? Effect.void : Effect.fail(new StillBusy(count)),
    ),
  );

const deferral = (message: string) =>
  new RemoteInstallError({
    code: "busy",
    message,
    remedy:
      "No hold was placed and no Session was touched; the updater tries again on its next run.",
  });

/**
 * Checks the Node every `poll` until no Session is busy. A wait that runs out
 * fails `busy` with the error `timedOut` makes from the wait's length.
 */
const waitUntilIdle = (
  client: DrainClient,
  wait: Pick<DrainOptions, "poll" | "wait">,
  timedOut: (waited: string) => RemoteInstallError,
) =>
  busyCount(client).pipe(
    Effect.retry({
      schedule: Schedule.spaced(wait.poll),
      while: (error) => error._tag === "StillBusy",
    }),
    Effect.catchTag("StillBusy", (busy) =>
      Effect.fail(
        drainFailure(`${String(busy.count)} Sessions are still busy.`),
      ),
    ),
    Effect.timeoutOrElse({
      duration: wait.wait,
      orElse: () => Effect.fail(timedOut(Duration.format(wait.wait))),
    }),
  );

/**
 * Defers the update while any Session is active, before a hold exists: new
 * work is never blocked for an update that cannot start yet. With an idle
 * wait, the check repeats every `IDLE_POLL` until the Node goes idle or the
 * wait runs out; with none, the first busy check defers.
 */
export const deferWhileBusy = (
  client: DrainClient,
  idleWait: Duration.Duration,
) =>
  Duration.isZero(idleWait)
    ? busyCount(client).pipe(
        Effect.catchTag("StillBusy", (busy) =>
          Effect.fail(
            deferral(
              `${String(busy.count)} Sessions are active, so the update waits.`,
            ),
          ),
        ),
      )
    : waitUntilIdle(client, { poll: IDLE_POLL, wait: idleWait }, (waited) =>
        deferral(`Sessions did not become idle within ${waited}.`),
      );

const settleTimedOut = (waited: string) =>
  new RemoteInstallError({
    code: "busy",
    message: `Sessions did not finish their work within ${waited}.`,
    remedy: "Skip this update and run it again once the Sessions are idle.",
  });

/** Counts the Sessions still busy now, for a restart that goes ahead with them. */
const countCut = (client: DrainClient, cut: Ref.Ref<number>) =>
  busyCount(client).pipe(
    Effect.catchTag("StillBusy", (busy) => Ref.set(cut, busy.count)),
  );

/**
 * The wait after the holds. A drain fails `busy` when it runs out; a restart
 * that goes ahead counts the Sessions still busy instead and succeeds.
 */
export const settled = (client: DrainClient, options: DrainOptions) => {
  const wait = waitUntilIdle(client, options, settleTimedOut);
  const { busyRestart } = options;
  return busyRestart === undefined
    ? wait
    : wait.pipe(
        Effect.catchIf(
          (error) => error.code === "busy",
          () => countCut(client, busyRestart.cut),
        ),
      );
};
