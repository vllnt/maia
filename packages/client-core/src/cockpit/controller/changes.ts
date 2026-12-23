import type { NodeChange } from "@maiaos/sdk";
import {
  Duration,
  Effect,
  Schedule,
  Stream,
  SubscriptionRef,
  SynchronizedRef,
} from "effect";

import { NodeChanges } from "../../presentation/index.js";
import { read } from "../client/index.js";
import {
  applyAttention,
  applySessions,
  holdsRevision,
  type PortfolioIndex,
} from "../portfolio/index.js";

import { connect, observeOnce, RECONNECT_BACKOFF } from "./observe.js";
import {
  type CockpitDependencies,
  type Link,
  publish,
  type Ref,
} from "./state.js";

/** Most Session IDs one `session.observe` names (protocol policy). */
const OBSERVE_IDS = 32;

const BUSY_OBSERVE_EVERY = Duration.seconds(2);

const IDLE_OBSERVE_EVERY = Duration.seconds(10);

const COALESCE_WITHIN = Duration.millis(150);

const MAX_TARGETED_READS = 64;

const RESUBSCRIBE_AFTER = Duration.seconds(2);

/** Session IDs a batch changed past the revisions the index holds. */
const changedSessions = (
  index: PortfolioIndex,
  batch: readonly NodeChange[],
) => [
  ...new Set(
    batch.flatMap((change) =>
      change.kind === "records"
        ? (change.changed ?? [])
            .filter(
              (aggregate) =>
                aggregate.type === "session" &&
                !holdsRevision(index, aggregate.id, aggregate.revision),
            )
            .map((aggregate) => aggregate.id)
        : [],
    ),
  ),
];

const needsReload = (batch: readonly NodeChange[]): boolean =>
  batch.some(
    (change) =>
      change.kind === "resync" ||
      change.aggregateTypes.some(
        (type) => type === "container" || type === "project",
      ),
  );

/**
 * The Node's attention value of the Sessions a change touched; a Session
 * without a live runtime has no other source until the next index load.
 */
const observeAttention = (
  deps: CockpitDependencies,
  ref: Ref,
  ids: readonly string[],
) =>
  Effect.forEach(
    Array.from({ length: Math.ceil(ids.length / OBSERVE_IDS) }, (_, chunk) =>
      ids.slice(chunk * OBSERVE_IDS, (chunk + 1) * OBSERVE_IDS),
    ),
    (sessionIds) =>
      read("session.observe", (options) =>
        deps.client.observeSessions({ sessionIds }, options),
      ).pipe(
        Effect.flatMap((result) =>
          publish(ref, (state) => ({
            ...state,
            index: applyAttention(state.index, result.items),
          })),
        ),
        Effect.catch(() => Effect.void),
      ),
    { concurrency: 2, discard: true },
  );

const readChanged = (
  deps: CockpitDependencies,
  ref: Ref,
  ids: readonly string[],
) =>
  Effect.forEach(
    ids,
    (sessionId) =>
      read("session.show", (options) =>
        deps.client.showSession({ sessionId }, options),
      ).pipe(
        Effect.map((result) => [result.session]),
        Effect.catch(() => Effect.succeed([])),
      ),
    { concurrency: 4 },
  ).pipe(
    Effect.flatMap((found) =>
      publish(ref, (state) => ({
        ...state,
        index: applySessions(state.index, found.flat()),
      })),
    ),
    Effect.andThen(observeAttention(deps, ref, ids)),
  );

/**
 * Applies one coalesced batch of committed changes: targeted `session.show`
 * reads for the Sessions it touched, or one reload when the Workspace or
 * Project tree changed, the feed resynced or the batch is too large.
 */
const applyBatch = (deps: Link, ref: Ref, batch: readonly NodeChange[]) =>
  Effect.gen(function* () {
    const state = yield* SubscriptionRef.get(ref);
    const ids = changedSessions(state.index, batch);
    // Later batches wait behind this reload, which reads everything they carry.
    if (needsReload(batch) || ids.length > MAX_TARGETED_READS)
      return yield* connect(deps, ref);
    if (ids.length > 0) yield* readChanged(deps, ref, ids);
    if (batch.some((change) => change.kind === "records"))
      yield* observeOnce(deps, ref);
  });

/**
 * One change feed for the whole Node, resubscribed after a loss with the
 * reconnect backoff, which restarts once the feed delivers. Each subscription
 * reads the Node instance again, so a restarted Node or a failed first status
 * read recovers. The snapshot that opens the first subscription follows the
 * initial load and does not reload the index a second time.
 */
export const followChanges = (deps: Link, ref: Ref) =>
  Effect.gen(function* () {
    const changes = yield* NodeChanges;
    const opening = yield* SynchronizedRef.make(true);
    yield* Stream.unwrap(
      Effect.map(deps.instance, (instanceId) => changes.watch(instanceId)),
    ).pipe(
      Stream.retry(RECONNECT_BACKOFF),
      Stream.repeat(Schedule.spaced(RESUBSCRIBE_AFTER)),
      Stream.groupedWithin(512, COALESCE_WITHIN),
      Stream.mapEffect((batch) =>
        SynchronizedRef.getAndSet(opening, false).pipe(
          Effect.map((first) =>
            first ? batch.filter((change) => change.kind !== "resync") : batch,
          ),
        ),
      ),
      Stream.runForEach((batch) => applyBatch(deps, ref, batch)),
    );
  });

/** Runtime health has no committed event, so one call per interval reads it. */
export const followRuntimes = (deps: CockpitDependencies, ref: Ref) =>
  Effect.forever(
    SubscriptionRef.get(ref).pipe(
      Effect.flatMap((state) =>
        Effect.sleep(
          [...state.runtimes.values()].some(
            (runtime) => runtime.turn !== undefined,
          )
            ? BUSY_OBSERVE_EVERY
            : IDLE_OBSERVE_EVERY,
        ),
      ),
      Effect.andThen(observeOnce(deps, ref)),
    ),
  );
