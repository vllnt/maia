import type { NodeChange, SessionStopResult } from "@maiaos/sdk";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Schedule,
  type Scope,
  Semaphore,
  Stream,
  SubscriptionRef,
  SynchronizedRef,
} from "effect";

import { nextCompactId } from "../id-generator/index.js";
import {
  NODE_AUTH,
  NODE_CONNECTING,
  type NodeRegistry,
} from "../node-registry/index.js";
import { NodeChanges } from "../presentation/index.js";

import {
  type AttentionItem,
  deriveAttention,
  type SessionRuntime,
} from "./attention.js";
import {
  type CockpitClient,
  CockpitError,
  type CockpitErrorReason,
  mutate,
  read,
} from "./client.js";
import {
  applyAttention,
  applySessions,
  DEFAULT_PORTFOLIO_LIMITS,
  emptyPortfolioIndex,
  holdsRevision,
  loadPortfolioIndex,
  mergeFresher,
  type PortfolioIndex,
  type PortfolioLimits,
} from "./portfolio-index.js";

/**
 * Everything the cockpit shows, from one Node. `runtimeCoverage` is
 * `partial` when the Node reported its observation cap, so a missing
 * runtime row is not proof that a Session is idle.
 */
export type CockpitState = {
  readonly attention: readonly AttentionItem[];
  readonly error?: CockpitErrorReason;
  readonly index: PortfolioIndex;
  /** When a whole-Node read last succeeded, in `Clock` milliseconds. */
  readonly lastReadAt?: number;
  readonly observedAt?: string;
  /**
   * The rows may lack records, so counts are lower bounds: the Node has not
   * answered yet, or it capped what it returned.
   */
  readonly partial: boolean;
  readonly runtimeCoverage: "complete" | "partial";
  readonly runtimes: ReadonlyMap<string, SessionRuntime>;
  /** The latest whole-Node read failed, so the rows may be older than the Node. */
  readonly stale: boolean;
  readonly status: "error" | "loading" | "ready";
  /** Increments on every published change, for cheap view memoization. */
  readonly version: number;
};

export type CockpitDependencies = {
  readonly client: CockpitClient;
  /** The answering Node process instance, from `node.status`. */
  readonly instance: Effect.Effect<string, CockpitError>;
  readonly limits?: PortfolioLimits;
  readonly nodeId: string;
  readonly registry: NodeRegistry;
};

/** The dependencies with the gate that admits one whole-Node load at a time. */
type Link = CockpitDependencies & { readonly loads: Semaphore.Semaphore };

/** Session lifecycle actions the cockpit runs at a revision a person saw. */
export type LifecycleAction = "archive" | "resume" | "stop";

/** One lifecycle action bound to the exact Session revision a person saw. */
export type LifecycleRequest = {
  readonly action: LifecycleAction;
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly sessionId: string;
};

/** What every lifecycle answer shares: the Session after it and its receipt. */
export type LifecycleResult = Pick<
  SessionStopResult,
  "delivery" | "receipt" | "session"
>;

export type Cockpit = {
  readonly changes: Stream.Stream<CockpitState>;
  readonly current: Effect.Effect<CockpitState>;
  /**
   * Runs a lifecycle action. After `outcome_unknown`, call again with the
   * same request: the Node answers the original command, never a second one.
   */
  readonly lifecycle: (
    request: LifecycleRequest,
  ) => Effect.Effect<LifecycleResult, CockpitError>;
  /** Prepares a lifecycle action at the revision the cockpit shows now. */
  readonly prepareLifecycle: (
    action: LifecycleAction,
    sessionId: string,
  ) => Effect.Effect<LifecycleRequest, CockpitError>;
  /** One load attempt, for a person who asks again; a failure stays shown. */
  readonly reload: Effect.Effect<void>;
};

/** Observation cap of `session.observe` without IDs (protocol policy). */
export const OBSERVE_CAP = 64;
/** Most Session IDs one `session.observe` names (protocol policy). */
const OBSERVE_IDS = 32;
const BUSY_OBSERVE_EVERY = Duration.seconds(2);
const IDLE_OBSERVE_EVERY = Duration.seconds(10);
const COALESCE_WITHIN = Duration.millis(150);
const MAX_TARGETED_READS = 64;
const RESUBSCRIBE_AFTER = Duration.seconds(2);
/** A failed load or a lost change feed retries after 2 s, doubling to 30 s, until the Node answers. */
const RECONNECT_BACKOFF = Schedule.min([
  Schedule.exponential(Duration.seconds(2)),
  Schedule.spaced(Duration.seconds(30)),
]);

type Ref = SubscriptionRef.SubscriptionRef<CockpitState>;

const initialState = (nodeId: string): CockpitState => ({
  attention: [],
  index: emptyPortfolioIndex(nodeId),
  partial: true,
  runtimeCoverage: "complete",
  runtimes: new Map(),
  stale: false,
  status: "loading",
  version: 0,
});

/** Every change recomputes attention and coverage from the same index and runtimes. */
const publish = (ref: Ref, change: (state: CockpitState) => CockpitState) =>
  SubscriptionRef.update(ref, (state) => {
    const next = change(state);
    return {
      ...next,
      attention: deriveAttention(
        next.index.sessions.values(),
        next.index.attention,
      ),
      partial:
        next.lastReadAt === undefined ||
        next.index.coverage === "truncated" ||
        next.runtimeCoverage === "partial",
      version: state.version + 1,
    };
  });

/** The Node answered a whole-Node read. */
const readNow = Effect.map(Clock.currentTimeMillis, (lastReadAt) => ({
  lastReadAt,
  stale: false,
}));

/** The credential is valid, but its role may not make this request. */
const refusesRole = (error: CockpitError): boolean =>
  error.reason === "denied" &&
  (error.code === "authorization_failed" || error.code === "role_denied");

/** The Node authorizes the credential but refused this request, so it answered. */
const answeredBy = (error: CockpitError): boolean =>
  error.reason === "refused" ||
  error.reason === "unavailable" ||
  refusesRole(error);

/** The Node, or the client's own check, rejects the credential. */
const rejectsCredential = (error: CockpitError): boolean =>
  error.reason === "denied" &&
  (error.code === "authentication_failed" ||
    error.code === "credential_invalid");

/**
 * What one exchange says about the Node. An answer, even a refusal, counts as
 * contact. No answer marks the Node connecting or unreachable, with its
 * reason. A rejected credential marks it `auth`: the Desktop bridge reads the
 * descriptor for every request, so the rejection is on a fresh one. A local
 * outcome, such as a declined sheet, says nothing about the Node.
 */
const recordOutcome = (deps: CockpitDependencies, error: CockpitError) => {
  if (error.code === NODE_CONNECTING)
    return deps.registry.recordFailure(deps.nodeId, NODE_CONNECTING);
  if (error.reason === "offline" || error.reason === "outcome_unknown")
    return deps.registry.recordFailure(
      deps.nodeId,
      error.detail ?? error.code ?? error.reason,
    );
  if (rejectsCredential(error))
    return deps.registry.recordFailure(deps.nodeId, NODE_AUTH);
  return answeredBy(error)
    ? deps.registry.recordContact(deps.nodeId)
    : Effect.void;
};

const recorded = <TValue>(
  deps: CockpitDependencies,
  effect: Effect.Effect<TValue, CockpitError>,
) =>
  effect.pipe(
    Effect.tap(() => Effect.ignore(deps.registry.recordContact(deps.nodeId))),
    Effect.tapError((error) => Effect.ignore(recordOutcome(deps, error))),
  );

/** A role that may not observe leaves the copy fresh; any other failed read leaves it stale. */
const unobserved = (ref: Ref, error: CockpitError) =>
  refusesRole(error)
    ? Effect.void
    : publish(ref, (state) => ({ ...state, stale: true }));

const observeOnce = (deps: CockpitDependencies, ref: Ref) =>
  recorded(
    deps,
    read("session.observe", (options) =>
      deps.client.observeSessions({}, options),
    ),
  ).pipe(
    Effect.flatMap((result) =>
      Effect.flatMap(readNow, (answered) =>
        publish(ref, (state) => ({
          ...state,
          ...(state.status === "error" ? {} : answered),
          index: applyAttention(state.index, result.items),
          observedAt: result.observedAt,
          runtimeCoverage:
            result.items.length >= OBSERVE_CAP ? "partial" : "complete",
          runtimes: new Map(
            result.items.flatMap((item) =>
              item.runtime === undefined
                ? []
                : [[item.sessionId, item.runtime] as const],
            ),
          ),
        })),
      ),
    ),
    Effect.catch((error) => unobserved(ref, error)),
  );

const loadFailed = (ref: Ref, error: CockpitError) =>
  publish(ref, (state) => ({
    ...state,
    error: error.reason,
    stale: true,
    status: "error",
  })).pipe(Effect.andThen(Effect.fail(error)));

const loadSucceeded = (ref: Ref, index: PortfolioIndex) =>
  Effect.flatMap(readNow, (answered) =>
    publish(ref, ({ error: _error, ...state }) => ({
      ...state,
      ...answered,
      index: mergeFresher(state.index, index),
      status: "ready",
    })),
  );

/**
 * One whole-Node load, alone in flight, then one runtime read, even after a
 * failure. A failure publishes first, then fails the attempt, so a caller may
 * retry it. A runtime read does not freshen an index that failed.
 */
const loadIndex = (deps: Link, ref: Ref) =>
  deps.loads
    .withPermits(1)(
      recorded(
        deps,
        loadPortfolioIndex(
          deps.client,
          deps.nodeId,
          deps.limits ?? DEFAULT_PORTFOLIO_LIMITS,
        ),
      ).pipe(
        Effect.matchEffect({
          onFailure: (error) => loadFailed(ref, error),
          onSuccess: (index) => loadSucceeded(ref, index),
        }),
      ),
    )
    .pipe(
      Effect.tapError(() => observeOnce(deps, ref)),
      Effect.andThen(observeOnce(deps, ref)),
    );

/** Loads the Node until it answers, whatever failed, waiting the backoff between attempts. */
const connect = (deps: Link, ref: Ref, load = loadIndex(deps, ref)) =>
  load.pipe(Effect.retry(RECONNECT_BACKOFF));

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
const followChanges = (deps: Link, ref: Ref) =>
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
const followRuntimes = (deps: CockpitDependencies, ref: Ref) =>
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

const OPERATION = {
  archive: "session.archive",
  resume: "session.resume",
  stop: "session.stop",
} as const;

const prepareLifecycle =
  (ref: Ref) =>
  (
    action: LifecycleAction,
    sessionId: string,
  ): Effect.Effect<LifecycleRequest, CockpitError> =>
    Effect.gen(function* () {
      const session = (yield* SubscriptionRef.get(ref)).index.sessions.get(
        sessionId,
      );
      if (session === undefined)
        return yield* new CockpitError({
          message: "This Session is not in the current view.",
          operation: OPERATION[action],
          reason: "invalid",
        });
      return {
        action,
        commandId: yield* nextCompactId("command"),
        expectedRevision: session.revision,
        sessionId,
      };
    });

const send = (
  client: CockpitDependencies["client"],
  { action, ...parameters }: LifecycleRequest,
): Effect.Effect<LifecycleResult, CockpitError> => {
  switch (action) {
    case "archive":
      return mutate("session.archive", (options) =>
        client.archiveSession(parameters, options),
      );
    case "resume":
      return mutate("session.resume", (options) =>
        client.resumeSession(parameters, options),
      );
    case "stop":
      return mutate("session.stop", (options) =>
        client.stopSession(parameters, options),
      );
  }
};

const lifecycle =
  (deps: CockpitDependencies, ref: Ref) =>
  (request: LifecycleRequest): Effect.Effect<LifecycleResult, CockpitError> =>
    send(deps.client, request).pipe(
      Effect.tap((result) =>
        publish(ref, (state) => ({
          ...state,
          index: applySessions(state.index, [result.session]),
        })),
      ),
    );

/**
 * Loads the Node until it answers. The change feed and the runtime read start
 * once the first attempt ended, whatever it said, and run beside any retries.
 */
const keepCurrent = (link: Link, ref: Ref) =>
  Effect.gen(function* () {
    const attempted = yield* Deferred.make<boolean>();
    const first = loadIndex(link, ref).pipe(
      Effect.ensuring(Deferred.succeed(attempted, true)),
    );
    const follow = Effect.all(
      [followChanges(link, ref), followRuntimes(link, ref)],
      { concurrency: "unbounded", discard: true },
    );
    yield* Effect.all(
      [
        connect(link, ref, first),
        Deferred.await(attempted).pipe(Effect.andThen(follow)),
      ],
      { concurrency: "unbounded", discard: true },
    );
  });

const openLink = (deps: CockpitDependencies): Effect.Effect<Link> =>
  Effect.map(Semaphore.make(1), (loads) => ({ ...deps, loads }));

/**
 * Starts the cockpit for one Node inside the caller's scope: one bounded
 * index load, one change feed and one runtime read per interval, whatever the number
 * of Workspaces, Projects and Sessions it shows. A failed load retries with
 * backoff until the Node answers, and the change feed resubscribes on the same
 * backoff; closing the scope stops all three.
 */
export const makeCockpit = (
  deps: CockpitDependencies,
): Effect.Effect<Cockpit, never, NodeChanges | Scope.Scope> =>
  Effect.gen(function* () {
    const ref = yield* SubscriptionRef.make(initialState(deps.nodeId));
    const changes = yield* NodeChanges;
    const link = yield* openLink(deps);
    yield* Effect.forkScoped(
      keepCurrent(link, ref).pipe(Effect.provideService(NodeChanges, changes)),
    );
    return {
      changes: SubscriptionRef.changes(ref),
      current: SubscriptionRef.get(ref),
      lifecycle: lifecycle(deps, ref),
      prepareLifecycle: prepareLifecycle(ref),
      reload: Effect.ignore(loadIndex(link, ref)),
    };
  });
