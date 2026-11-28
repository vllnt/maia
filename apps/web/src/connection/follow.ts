import { type Duration, Effect, Stream } from "effect";

import { type Interest, SAFETY_EVERY, type Wake } from "./changes";
import { Connection } from "./connection";

/** How a live read follows the Node: its slow safety poll, and the changes that wake it. */
export type Pace = {
  readonly every: Duration.Input;
  readonly wake: Stream.Stream<unknown, never, Connection>;
};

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
 * the stream, while the page tries the stream again with backoff.
 */
export const followChanges = (
  interest: Interest,
  fallback: Duration.Input,
): Pace => ({ every: SAFETY_EVERY, wake: nodeChanges(interest, fallback) });

/** A live read of one Session's transcript: as `followChanges`, woken by that Session's items. */
export const followSession = (
  sessionId: string,
  fallback: Duration.Input,
): Pace => ({ every: SAFETY_EVERY, wake: sessionChanges(sessionId, fallback) });
