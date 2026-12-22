import { Effect, FiberMap, Queue, Semaphore } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ObservationCommitSignal } from "../../../storage/journal/index.js";

import { type Following, syncFollowers } from "./follow.js";
import {
  readWatches,
  REMOTE_CHILD_READ_INTERVAL,
  type RemoteWakeServices,
} from "./reads.js";

/**
 * Reads the watches and moves the followers to them under one permit, so a
 * sync from an older list never undoes a newer one.
 */
const followWatched = (services: RemoteWakeServices, following: Following) =>
  following.permit.withPermits(1)(
    services.database
      .listRemoteChildWatches()
      .pipe(Effect.tap((watches) => syncFollowers(following, watches))),
  );

/** One pass of the loop: follow the watched children, read them, and nudge the sender after a read that found a wake. */
const readPass = (
  services: RemoteWakeServices,
  following: Following,
  nudge: Effect.Effect<void>,
) =>
  followWatched(services, following).pipe(
    Effect.flatMap((watches) => readWatches(services, watches)),
    Effect.flatMap((found) => (found > 0 ? nudge : Effect.void)),
    Effect.catch((error: NodeRuntimeError) =>
      Effect.logWarning(
        "maia.node.remote_child_read_failed",
        new Map<string, unknown>([["code", error.code]]),
      ),
    ),
  );

/**
 * Starts a follower for each child as soon as this Node links it: linking
 * commits a journal event, so the follower set moves with every commit, and
 * the new stream's start calls for the first read.
 */
const followOnCommit = (
  services: RemoteWakeServices,
  following: Following,
  commits: ObservationCommitSignal,
) =>
  Effect.forever(
    Effect.gen(function* () {
      const generation = yield* commits.generation;
      yield* followWatched(services, following).pipe(
        Effect.catch((error: NodeRuntimeError) =>
          Effect.logWarning(
            "maia.node.remote_child_watches_failed",
            new Map<string, unknown>([["code", error.code]]),
          ),
        ),
      );
      yield* commits.awaitAfter(generation);
    }),
  );

/**
 * Reads the watched children on other Nodes for the life of the caller's
 * scope, at once when a child's stream calls for it and otherwise
 * every interval, and nudges the parent-wake sender after a read that found a
 * wake. A ring during a read runs one more read. The log records a failed
 * read, and the next read retries.
 */
export const startRemoteChildWakes = (
  services: RemoteWakeServices,
  nudge: Effect.Effect<void>,
  commits: ObservationCommitSignal,
): Effect.Effect<never> =>
  Effect.scoped(
    Effect.gen(function* () {
      const rings = yield* Queue.dropping<true>(1);
      const following: Following = {
        followers: yield* FiberMap.make<string>(),
        permit: yield* Semaphore.make(1),
        reader: services.reader,
        ring: Queue.offer(rings, true).pipe(Effect.asVoid),
        unstreamed: new Set(),
      };
      yield* Effect.forkScoped(followOnCommit(services, following, commits));
      return yield* Effect.forever(
        readPass(services, following, nudge).pipe(
          Effect.andThen(
            Effect.raceFirst(
              Effect.sleep(REMOTE_CHILD_READ_INTERVAL),
              Queue.take(rings),
            ),
          ),
        ),
      );
    }),
  );

export {
  callsForRead,
  followedWatches,
  STREAMS_SATURATED_CODE,
  STREAMS_UNSUPPORTED_CODE,
} from "./follow.js";
export type { RemoteChildReader } from "./reads.js";
export {
  MAX_REMOTE_CHILD_DETAIL_BYTES,
  readRemoteChildren,
  REMOTE_CHILD_READ_INTERVAL,
  remoteChildDetail,
  requestWakesOf,
  turnWakesOf,
} from "./reads.js";
