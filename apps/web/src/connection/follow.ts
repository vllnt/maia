import { type Duration, Effect, Stream } from "effect";

import type { Fault } from "./requests";
import { type Interest, SAFETY_EVERY, type Wake } from "./service";
import { Connection } from "./service";

/**
 * How a live read follows the Node: its slow safety poll, the wait before it
 * reads again after a failed or busy answer, which failures read again so,
 * and the changes that wake it.
 */
export type Pace = {
  readonly every: Duration.Input;
  readonly retried: (fault: Fault) => boolean;
  readonly retry: Duration.Input;
  readonly wake: Stream.Stream<unknown, never, Connection>;
};

/**
 * The failures a live read asks again for on its own: a busy Node, one
 * that answered with an error, and one that did not answer. A machine or an account with no room (`full`), a
 * role that may not read (`denied`) and a read the Node lacks
 * (`unavailable`) hold until a person acts, so the read waits for a change
 * or the safety poll instead (D-398).
 */
export const retriedFault = (fault: Fault): boolean =>
  fault === "busy" || fault === "failed" || fault === "offline";

/** The page's wake for the records `interest` names, ticking every `fallback` while the change stream is down. */
export const nodeChanges = (
  interest: Interest,
  fallback: Duration.Input,
): Stream.Stream<Wake, never, Connection> =>
  Stream.unwrap(
    Effect.service(Connection).pipe(
      Effect.map(({ changes }) => changes.wakeOf(interest, fallback)),
    ),
  );

/** The page's wake for one Session's new transcript items, ticking every `fallback` while its stream is down. */
export const sessionChanges = (
  sessionId: string,
  fallback: Duration.Input,
): Stream.Stream<Wake, never, Connection> =>
  Stream.unwrap(
    Effect.service(Connection).pipe(
      Effect.map(({ changes }) => changes.wakeOfSession(sessionId, fallback)),
    ),
  );

/**
 * A live read that follows the Node's changes: it reads again at each change
 * of the records `interest` names, and every `SAFETY_EVERY` besides. While
 * the change stream is down it reads every `fallback`, its interval before
 * the stream, while the page tries the stream again with backoff. A read
 * that answers busy (`unsettled`) or fails for a fault `retriedFault`
 * names reads again every `fallback` too, until one settles: a change may
 * never come to wake it.
 */
export const followChanges = (
  interest: Interest,
  fallback: Duration.Input,
): Pace => ({
  every: SAFETY_EVERY,
  retried: retriedFault,
  retry: fallback,
  wake: nodeChanges(interest, fallback),
});

/** A live read of one Session's transcript: as `followChanges`, woken by that Session's items. */
export const followSession = (
  sessionId: string,
  fallback: Duration.Input,
): Pace => ({
  every: SAFETY_EVERY,
  retried: retriedFault,
  retry: fallback,
  wake: sessionChanges(sessionId, fallback),
});
