import { MaiaClientError } from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";

import type { CliNodeConnection } from "../../local-node/index.js";

/** A failed attempt retries after 2 s, doubling to 30 s: the pace of client-core's cockpit. */
const RECONNECT_BACKOFF = Schedule.min([
  Schedule.exponential(Duration.seconds(2)),
  Schedule.spaced(Duration.seconds(30)),
]);

/** Requests in a row a connection leaves unanswered before it counts as lost; one slow read is not enough. */
export const UNANSWERED_BEFORE_LOST = 3;

/** Opens one connection; what it starts, such as a remote Node's bridge, lives in `scope`. */
export type OpenConnection = (
  scope: Scope.Scope,
) => Effect.Effect<CliNodeConnection, unknown, SecureRandom.SecureRandom>;

type Live = {
  readonly connection: CliNodeConnection;
  readonly lost: Latch.Latch;
  readonly unanswered: number;
};

type Held = Live | { readonly failure: MaiaClientError };

/**
 * A request that found no live connection. The reason names the state the
 * way the Desktop's native bridge does, so client-core reports the Node as
 * connecting or unreachable.
 */
export const noConnection = (
  reason: "node_connecting" | "node_unreachable",
  detail?: string,
): MaiaClientError =>
  new MaiaClientError(
    "transport_failure",
    "The Node has no live connection; nothing was sent.",
    { cause: { reason, ...(detail === undefined ? {} : { detail }) } },
  );

export type HeldConnection = {
  /** The connection now held, or at once the failure of the latest attempt to open one. */
  readonly current: Effect.Effect<CliNodeConnection, MaiaClientError>;
  /**
   * Notes how a request on `connection` ended: an answer, or none before its
   * deadline. The third unanswered one in a row drops the connection.
   */
  readonly heard: (
    connection: CliNodeConnection,
    answered: boolean,
  ) => Effect.Effect<void>;
  /** Drops `connection` if still held, so the next one opens at once. */
  readonly lose: (connection: CliNodeConnection) => Effect.Effect<void>;
};

/** Runs `change` while `connection` is still the one held. */
const ifHeld =
  (state: Ref.Ref<Held>) =>
  (
    connection: CliNodeConnection,
    change: (live: Live) => readonly [Effect.Effect<unknown>, Held],
  ): Effect.Effect<void> =>
    Effect.asVoid(
      Effect.flatten(
        Ref.modify(state, (held) =>
          "connection" in held && held.connection === connection
            ? change(held)
            : [Effect.void, held],
        ),
      ),
    );

const view = (state: Ref.Ref<Held>): HeldConnection => {
  const onHeld = ifHeld(state);
  return {
    current: Effect.flatMap(Ref.get(state), (held) =>
      "connection" in held
        ? Effect.succeed(held.connection)
        : Effect.fail(held.failure),
    ),
    heard: (connection, answered) =>
      onHeld(connection, (live) => {
        const unanswered = answered ? 0 : live.unanswered + 1;
        return [
          unanswered >= UNANSWERED_BEFORE_LOST ? live.lost.open : Effect.void,
          { ...live, unanswered },
        ];
      }),
    lose: (connection) => onHeld(connection, (live) => [live.lost.open, live]),
  };
};

/**
 * One connection from open to loss, in a scope of its own: losing it closes
 * what it opened, and a failed open leaves nothing behind for the retry.
 */
const generation = (
  open: OpenConnection,
  state: Ref.Ref<Held>,
  attempted: Latch.Latch,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const connection = yield* Effect.flatMap(Effect.scope, open).pipe(
        Effect.tapError((error) =>
          Ref.set(state, {
            // The dashboard shows the detail as the Node's last failure. A Maia
            // error's message is Maia's own wording; another error's may name a path.
            failure: noConnection(
              "node_unreachable",
              error instanceof MaiaClientError ? error.message : undefined,
            ),
          }).pipe(Effect.andThen(attempted.open)),
        ),
      );
      const lost = yield* Latch.make();
      yield* Ref.set(state, { connection, lost, unanswered: 0 });
      yield* attempted.open;
      yield* lost.await;
      yield* Ref.set(state, { failure: noConnection("node_connecting") });
    }),
  );

/**
 * Holds one connection to a Node for the caller's scope. It opens the first
 * one before returning, then reopens a lost one, retrying with backoff for as
 * long as the scope lives, so a request never opens a connection itself.
 * A loss reopens at once, without the backoff: nothing but a request's outcome
 * drops a connection, so reopens keep the pace of the requests, and one that
 * stops answering drops after three deadlines in a row.
 */
export const holdConnection = (
  open: OpenConnection,
): Effect.Effect<
  HeldConnection,
  never,
  Scope.Scope | SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const state = yield* Ref.make<Held>({
      failure: noConnection("node_connecting"),
    });
    const attempted = yield* Latch.make();
    yield* Effect.forkScoped(
      Effect.forever(
        generation(open, state, attempted).pipe(
          Effect.retry(RECONNECT_BACKOFF),
        ),
      ),
    );
    yield* attempted.await;
    return view(state);
  });
