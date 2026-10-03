import type { NodeChange, SessionStopResult } from "@maiaos/sdk";
import {
  Duration,
  Effect,
  Schedule,
  type Scope,
  Stream,
  SubscriptionRef,
  SynchronizedRef,
} from "effect";

import { nextCompactId } from "../id-generator/index.js";
import { NODE_CONNECTING, type NodeRegistry } from "../node-registry/index.js";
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
  readonly observedAt?: string;
  readonly runtimeCoverage: "complete" | "partial";
  readonly runtimes: ReadonlyMap<string, SessionRuntime>;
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

type Ref = SubscriptionRef.SubscriptionRef<CockpitState>;

const initialState = (nodeId: string): CockpitState => ({
  attention: [],
  index: emptyPortfolioIndex(nodeId),
  runtimeCoverage: "complete",
  runtimes: new Map(),
  status: "loading",
  version: 0,
});

/** Every change recomputes attention from the same index and runtimes. */
const publish = (ref: Ref, change: (state: CockpitState) => CockpitState) =>
  SubscriptionRef.update(ref, (state) => {
    const next = change(state);
    return {
      ...next,
      attention: deriveAttention(
        next.index.sessions.values(),
        next.index.attention,
      ),
      version: state.version + 1,
    };
  });

/** The Node itself refused, so the request reached it and it answered. */
const answeredBy = (error: CockpitError): boolean =>
  error.reason === "refused" ||
  error.reason === "unavailable" ||
  (error.reason === "denied" && error.code !== undefined);

/**
 * What one exchange says about the Node: an answer, even a refusal, counts as
 * contact; no answer marks it connecting or unreachable with its reason; a
 * local outcome such as a declined sheet says nothing about the Node.
 */
const recordOutcome = (deps: CockpitDependencies, error: CockpitError) => {
  if (error.code === NODE_CONNECTING)
    return deps.registry.recordFailure(deps.nodeId, NODE_CONNECTING);
  if (error.reason === "offline" || error.reason === "outcome_unknown")
    return deps.registry.recordFailure(
      deps.nodeId,
      error.detail ?? error.code ?? error.reason,
    );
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

const observeOnce = (deps: CockpitDependencies, ref: Ref) =>
  recorded(
    deps,
    read("session.observe", (options) =>
      deps.client.observeSessions({}, options),
    ),
  ).pipe(
    Effect.flatMap((result) =>
      publish(ref, (state) => ({
        ...state,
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
    Effect.catch(() => Effect.void),
  );

const loadIndex = (deps: CockpitDependencies, ref: Ref) =>
  recorded(
    deps,
    loadPortfolioIndex(
      deps.client,
      deps.nodeId,
      deps.limits ?? DEFAULT_PORTFOLIO_LIMITS,
    ),
  ).pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        publish(ref, (state) => ({
          ...state,
          error: error.reason,
          status: "error",
        })),
      onSuccess: (index) =>
        publish(ref, ({ error: _error, ...state }) => ({
          ...state,
          index: mergeFresher(state.index, index),
          status: "ready",
        })),
    }),
    Effect.andThen(observeOnce(deps, ref)),
  );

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
const applyBatch = (
  deps: CockpitDependencies,
  ref: Ref,
  batch: readonly NodeChange[],
) =>
  Effect.gen(function* () {
    const state = yield* SubscriptionRef.get(ref);
    const ids = changedSessions(state.index, batch);
    if (needsReload(batch) || ids.length > MAX_TARGETED_READS)
      return yield* loadIndex(deps, ref);
    if (ids.length > 0) yield* readChanged(deps, ref, ids);
    if (batch.some((change) => change.kind === "records"))
      yield* observeOnce(deps, ref);
  });

/**
 * One change feed for the whole Node, resubscribed after a loss. Each subscription reads the Node
 * instance again, so a restarted Node or a failed first status read
 * recovers. The snapshot that opens the first subscription follows the
 * initial load and does not reload the index a second time.
 */
const followChanges = (deps: CockpitDependencies, ref: Ref) =>
  Effect.gen(function* () {
    const changes = yield* NodeChanges;
    const opening = yield* SynchronizedRef.make(true);
    yield* Stream.unwrap(
      Effect.map(deps.instance, (instanceId) => changes.watch(instanceId)),
    ).pipe(
      Stream.retry(Schedule.spaced(RESUBSCRIBE_AFTER)),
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
 * Starts the cockpit for one Node inside the caller's scope: one bounded
 * index load, one change feed and one runtime read per interval, whatever the number
 * of Workspaces, Projects and Sessions it shows. Closing the scope stops
 * all three.
 */
export const makeCockpit = (
  deps: CockpitDependencies,
): Effect.Effect<Cockpit, never, NodeChanges | Scope.Scope> =>
  Effect.gen(function* () {
    const ref = yield* SubscriptionRef.make(initialState(deps.nodeId));
    const changes = yield* NodeChanges;
    yield* Effect.forkScoped(
      loadIndex(deps, ref).pipe(
        Effect.andThen(
          Effect.all(
            [
              followChanges(deps, ref).pipe(
                Effect.provideService(NodeChanges, changes),
              ),
              followRuntimes(deps, ref),
            ],
            { concurrency: "unbounded", discard: true },
          ),
        ),
      ),
    );
    return {
      changes: SubscriptionRef.changes(ref),
      current: SubscriptionRef.get(ref),
      lifecycle: lifecycle(deps, ref),
      prepareLifecycle: prepareLifecycle(ref),
      reload: loadIndex(deps, ref),
    };
  });
