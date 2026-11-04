import type { DatabaseSync } from "node:sqlite";

import { Effect, Fiber } from "effect";

/** The sends running for one database, by hook, so a removal can stop them. */
export type SendFence = {
  /** Interrupts and awaits every running send of a hook that is no longer active. */
  readonly drainInactive: (
    isActive: (webhookId: string) => boolean,
  ) => Effect.Effect<void>;
  /** Registers the calling fiber as a running send of the hook until `send` ends. */
  readonly guard: <TValue, TError, TServices>(
    webhookId: string,
    send: Effect.Effect<TValue, TError, TServices>,
  ) => Effect.Effect<TValue, TError, TServices>;
  /** Connections still open, including those of removed hooks whose sockets have not closed. */
  readonly openConnections: () => number;
  /** Wraps a `fetch` so the fence knows when its connection is fully closed. */
  readonly track: (
    webhookId: string,
    fetch: typeof globalThis.fetch,
  ) => typeof globalThis.fetch;
};

const noop = (): undefined => undefined;

type Connections = Map<string, Set<Effect.Effect<void>>>;

/** Remembers a request until its promise settles, which is after the connector closed the socket. */
const trackedFetch =
  (
    connections: Connections,
    webhookId: string,
    fetch: typeof globalThis.fetch,
  ): typeof globalThis.fetch =>
  (input, init) => {
    const request = fetch(input, init);
    const settled = request.then(noop, noop);
    const waiting = Effect.promise(() => settled);
    const pending = connections.get(webhookId) ?? new Set();
    pending.add(waiting);
    connections.set(webhookId, pending);
    void settled.then(() => {
      pending.delete(waiting);
      if (pending.size === 0) connections.delete(webhookId);
    });
    return request;
  };

const awaitClosed = (
  connections: Connections,
  isActive: (webhookId: string) => boolean,
) =>
  Effect.suspend(() =>
    Effect.all(
      [...connections]
        .filter(([webhookId]) => !isActive(webhookId))
        .flatMap(([, pending]) => [...pending]),
      { concurrency: "unbounded", discard: true },
    ),
  );

const makeSendFence = (): SendFence => {
  const running = new Map<Fiber.Fiber<unknown, unknown>, string>();
  // An interrupt returns before the connector's cleanup ends, so the fence follows each socket apart from the fibers.
  const connections: Connections = new Map();
  return {
    drainInactive: (isActive) =>
      Effect.suspend(() =>
        Effect.forEach(
          [...running].filter(([, webhookId]) => !isActive(webhookId)),
          ([fiber]) => Fiber.interrupt(fiber),
          { discard: true },
        ),
      ).pipe(Effect.andThen(awaitClosed(connections, isActive))),
    guard: (webhookId, send) =>
      Effect.withFiber((fiber) => {
        running.set(fiber, webhookId);
        return send.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              running.delete(fiber);
            }),
          ),
        );
      }),
    openConnections: () =>
      [...connections.values()].reduce((sum, pending) => sum + pending.size, 0),
    track: (webhookId, fetch) => trackedFetch(connections, webhookId, fetch),
  };
};

const fences = new WeakMap<DatabaseSync, SendFence>();

/** The one fence of a database; the engine and the removal share it. */
export const fenceOf = (database: DatabaseSync): SendFence => {
  const existing = fences.get(database);
  if (existing !== undefined) return existing;
  const created = makeSendFence();
  fences.set(database, created);
  return created;
};
