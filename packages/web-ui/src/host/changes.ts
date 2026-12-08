import type { LocalNodeClient, NodeChange } from "@maiaos/sdk";
import { Effect, Queue, Schedule, type Scope, Stream } from "effect";

import { instanceOf } from "./client.js";

/**
 * What the screens take of a host's change feed: the Node's change signals of
 * one instance. The SDK's `NodeChangeSource` of each platform
 * (`createBrowserNodeChangeSource`, `createShellNodeChangeSource`) is one; the
 * package names this one method, as its imports stop at the SDK's root.
 */
export type NodeChanges = {
  readonly watchNodeChanges: (
    instanceId: string,
  ) => Stream.Stream<NodeChange, unknown>;
};

/**
 * The wait that gathers a burst of changes into one read, as the web app's
 * change feed waits: a change shows within about this long and one read.
 */
export const CHANGE_SETTLE = "500 millis";

/** The wait before the feed opens again after it failed; each next wait doubles, up to 30 seconds. */
const RETRY = Schedule.min([
  Schedule.exponential("1 second"),
  Schedule.spaced("30 seconds"),
]);

/**
 * Opens the Node's change feed for the scope and returns what a live read
 * waits on between two reads: the next change of a record of `types`, or a
 * resync, settled by `CHANGE_SETTLE`. The feed follows the instance
 * `node.status` names, so it follows a restarted Node too, and a failed feed
 * opens again with backoff. With no source the wait never ends, and the
 * read's own timer alone wakes it.
 */
export const watchChanges = (
  client: LocalNodeClient,
  source: NodeChanges | undefined,
  types: readonly string[],
): Effect.Effect<Effect.Effect<void>, never, Scope.Scope> =>
  source === undefined
    ? Effect.succeed(Effect.never)
    : Effect.gen(function* () {
        const pending = yield* Queue.sliding<true>(1);
        yield* Effect.forkScoped(
          Stream.unwrap(
            Effect.map(instanceOf(client), source.watchNodeChanges),
          ).pipe(
            Stream.filter(
              (change) =>
                change.kind === "resync" ||
                change.aggregateTypes.some((type) => types.includes(type)),
            ),
            Stream.retry(RETRY),
            Stream.runForEach(() => Queue.offer(pending, true)),
            Effect.ignore,
          ),
        );
        return Queue.take(pending).pipe(
          Effect.andThen(Effect.sleep(CHANGE_SETTLE)),
          Effect.andThen(Queue.clear(pending)),
          Effect.asVoid,
        );
      });
