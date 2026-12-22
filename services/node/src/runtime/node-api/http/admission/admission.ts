import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect, Option, Ref, type Scope, Semaphore } from "effect";

/** Runs `operation` with one permit, or `saturated` at once when none is free. */
export const withAdmission = <TValue, TError>(
  permits: Semaphore.Semaphore,
  operation: Effect.Effect<TValue, TError>,
  saturated: Effect.Effect<TValue, TError>,
): Effect.Effect<TValue, TError> =>
  permits
    .withPermitsIfAvailable(1)(operation)
    .pipe(
      Effect.flatMap((result) =>
        Option.isSome(result) ? Effect.succeed(result.value) : saturated,
      ),
    );

/** The permits an established observation stream holds. */
export type NodeApiStreamSlots = {
  readonly connections: Semaphore.Semaphore;
  readonly nonControl: Semaphore.Semaphore;
  readonly observations: Semaphore.Semaphore;
};

/** Runs `stream` holding an established stream's permits, taken in order; `saturated` answers for the first one that is full. */
export const withStreamAdmission = <TValue, TError>(
  slots: NodeApiStreamSlots,
  stream: Effect.Effect<TValue, TError>,
  saturated: (reason: string) => Effect.Effect<TValue, TError>,
): Effect.Effect<TValue, TError> =>
  withAdmission(
    slots.nonControl,
    withAdmission(
      slots.connections,
      withAdmission(
        slots.observations,
        stream,
        saturated("The Node API observation limit was reached."),
      ),
      saturated("The Node API connection limit was reached."),
    ),
    saturated("The Node API non-control limit was reached."),
  );

/** What a handshake took: whether a pending permit was free, and the release that gives it back once. */
export type PendingPermit = {
  readonly held: boolean;
  readonly release: Effect.Effect<void>;
};

const releaseOnce = (permits: Semaphore.Semaphore, held: Ref.Ref<boolean>) =>
  Ref.getAndSet(held, false).pipe(
    Effect.flatMap((was) => (was ? permits.release(1) : Effect.void)),
    Effect.asVoid,
  );

/**
 * Takes one pending-handshake permit when one is free, for the enclosing
 * scope. `release` gives it back once the handshake authenticated; the
 * scope's end gives back a permit still held.
 */
export const takePendingPermit = (
  permits: Semaphore.Semaphore,
): Effect.Effect<PendingPermit, never, Scope.Scope> =>
  Effect.gen(function* () {
    const held = yield* Effect.acquireRelease(
      Effect.flatMap(permits.takeIfAvailable(1), Ref.make),
      (permit) => releaseOnce(permits, permit),
    );
    return {
      held: yield* Ref.get(held),
      release: releaseOnce(permits, held),
    };
  });

const awaitPeerDisconnect = (
  request: IncomingMessage,
  response: ServerResponse,
) =>
  Effect.callback<true>((resume) => {
    if (response.destroyed || request.socket.destroyed) {
      resume(Effect.succeed(true));
      return;
    }
    const onClose = () => {
      if (!response.writableEnded) resume(Effect.succeed(true));
    };
    response.once("close", onClose);
    request.socket.once("close", onClose);
    return Effect.sync(() => {
      response.off("close", onClose);
      request.socket.off("close", onClose);
    });
  });

/** Races `operation` against peer closure, interrupting it on disconnect. */
export const racePeerDisconnect = <TValue, TError>(
  request: IncomingMessage,
  response: ServerResponse,
  operation: Effect.Effect<TValue, TError>,
): Effect.Effect<Option.Option<TValue>, TError> =>
  Effect.raceFirst(
    Effect.map(operation, Option.some),
    Effect.as(awaitPeerDisconnect(request, response), Option.none()),
  );

/** Allocates the bounded admission semaphores for one Node API listener. */
export const makeNodeApiSlots = (maxConnections: number, maxSockets: number) =>
  Effect.all({
    connections: Semaphore.make(maxConnections),
    handshakes: Semaphore.make(maxSockets - maxConnections),
    nonControl: Semaphore.make(maxConnections - 1),
    observations: Semaphore.make(maxConnections - 2),
    terminalWaits: Semaphore.make(maxConnections - 3),
  });

/** Admits a non-control operation, bounding `terminal.wait` before ordinary slots. */
export const withNonControlAdmission = <TValue, TError>(
  slots: {
    readonly nonControl: Semaphore.Semaphore;
    readonly terminalWaits: Semaphore.Semaphore;
  },
  isTerminalWait: boolean,
  input: {
    readonly operation: Effect.Effect<TValue, TError>;
    readonly saturated: (reason: string) => Effect.Effect<TValue, TError>;
  },
): Effect.Effect<TValue, TError> =>
  withAdmission(
    slots.nonControl,
    isTerminalWait
      ? withAdmission(
          slots.terminalWaits,
          input.operation,
          input.saturated("The Node API terminal wait limit was reached."),
        )
      : input.operation,
    input.saturated("The Node API ordinary operation limit was reached."),
  );
