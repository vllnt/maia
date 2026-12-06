import {
  Data,
  Duration,
  Effect,
  Ref,
  type Scope,
  Semaphore,
  type Stream,
  SubscriptionRef,
} from "effect";

/**
 * What the Desktop host reports about its local Node (`node_lifecycle_*`).
 * The renderer never infers it: `ready` comes from the host alone, which
 * checked the Node's descriptor and an authenticated `node.status`.
 */
export type NodeLifecycleState =
  | { readonly instanceId: string; readonly state: "ready" }
  | { readonly reason: string; readonly state: "failed" | "unavailable" }
  | { readonly state: "detecting" | "starting" };

export class NodeLifecycleError extends Data.TaggedError("NodeLifecycleError")<{
  readonly message: string;
}> {}

/** The host's two lifecycle commands, lifted into Effect at the platform edge. */
export type NodeLifecycle = {
  readonly start: Effect.Effect<NodeLifecycleState, NodeLifecycleError>;
  readonly status: Effect.Effect<NodeLifecycleState, NodeLifecycleError>;
};

/**
 * Where the boot sequence is. `waiting` while the host starts or detects a
 * Node; `stopped` when it gave up and a person may start it again; `ready`
 * once the host reports a ready Node; routes read it from then on.
 */
export type BootState =
  | { readonly instanceId: string; readonly phase: "ready" }
  | { readonly phase: "checking" }
  | { readonly phase: "stopped"; readonly reason: string }
  | { readonly phase: "waiting" };

export type BootOptions = {
  /** First pause between status reads; doubles up to `maxDelay`. */
  readonly initialDelay?: Duration.Input;
  readonly maxDelay?: Duration.Input;
  /** How long to wait for a starting Node before stopping. */
  readonly timeout?: Duration.Input;
};

export type Boot = {
  readonly changes: Stream.Stream<BootState>;
  readonly current: Effect.Effect<BootState>;
  /** Runs the sequence again (the "Start Maia" action); ignored while one runs. */
  readonly restart: Effect.Effect<void>;
};

/** The host starts its Node in up to 60 seconds; leave headroom. */
const DEFAULTS = {
  initialDelay: Duration.millis(250),
  maxDelay: Duration.seconds(2),
  timeout: Duration.seconds(75),
} as const;

const settled = (lifecycle: NodeLifecycleState): BootState | undefined => {
  if (lifecycle.state === "ready")
    return { instanceId: lifecycle.instanceId, phase: "ready" };
  if (lifecycle.state === "failed" || lifecycle.state === "unavailable")
    return { phase: "stopped", reason: lifecycle.reason };
  return undefined;
};

type Run = {
  readonly lifecycle: NodeLifecycle;
  readonly options: Readonly<Record<keyof BootOptions, Duration.Duration>>;
  readonly ref: SubscriptionRef.SubscriptionRef<BootState>;
};

/** A bridge call that fails reads as an unreachable host. */
const unreachable: NodeLifecycleState = {
  reason: "host_unreachable",
  state: "unavailable",
};

const read = (
  effect: Effect.Effect<NodeLifecycleState, NodeLifecycleError>,
): Effect.Effect<NodeLifecycleState> =>
  effect.pipe(Effect.catch(() => Effect.succeed(unreachable)));

/**
 * A status read while the Node starts: a failed call is one missed answer,
 * not a verdict, so the sequence keeps waiting until its deadline.
 */
const poll = (
  effect: Effect.Effect<NodeLifecycleState, NodeLifecycleError>,
): Effect.Effect<NodeLifecycleState> =>
  effect.pipe(
    Effect.catch(() =>
      Effect.succeed<NodeLifecycleState>({ state: "starting" }),
    ),
  );

/** One pause, which doubles up to `maxDelay`, then one status read. */
const pollAfter = (
  run: Run,
  delay: Ref.Ref<Duration.Duration>,
): Effect.Effect<BootState | undefined> =>
  Ref.getAndUpdate(delay, (current) =>
    Duration.min(Duration.times(current, 2), run.options.maxDelay),
  ).pipe(
    Effect.flatMap((pause) => Effect.sleep(pause)),
    Effect.andThen(poll(run.lifecycle.status)),
    Effect.map(settled),
  );

/**
 * Status reads with a growing pause until the host reports the Node ready
 * or stopped. The caller bounds the whole wait.
 */
const waitForReady = (
  run: Run,
  current: NodeLifecycleState,
): Effect.Effect<BootState> =>
  Effect.gen(function* () {
    const outcome = settled(current);
    if (outcome !== undefined) return outcome;
    const delay = yield* Ref.make(run.options.initialDelay);
    return yield* Effect.repeat(pollAfter(run, delay), {
      until: (state): state is BootState => state !== undefined,
    });
  });

/**
 * Status; unless the Node is ready, one start (the host's start is
 * idempotent: it adopts a running Node, keeps a start in flight, or spawns
 * one); then status reads until the host reports ready or stopped. The
 * whole sequence, every host call included, ends at the timeout. The state
 * follows every step, so the screen tells the truth.
 */
const sequence = (run: Run) =>
  Effect.gen(function* () {
    yield* SubscriptionRef.set(run.ref, { phase: "checking" });
    const first = yield* read(run.lifecycle.status);
    if (first.state === "ready")
      return yield* SubscriptionRef.set(run.ref, {
        instanceId: first.instanceId,
        phase: "ready",
      });
    yield* SubscriptionRef.set(run.ref, { phase: "waiting" });
    const outcome = yield* waitForReady(run, yield* read(run.lifecycle.start));
    yield* SubscriptionRef.set(run.ref, outcome);
  }).pipe(
    Effect.timeoutOrElse({
      duration: run.options.timeout,
      orElse: () =>
        SubscriptionRef.set(run.ref, {
          phase: "stopped",
          reason: "readiness_timeout",
        }),
    }),
  );

const durations = (options: BootOptions) => ({
  initialDelay: Duration.fromInputUnsafe(
    options.initialDelay ?? DEFAULTS.initialDelay,
  ),
  maxDelay: Duration.fromInputUnsafe(options.maxDelay ?? DEFAULTS.maxDelay),
  timeout: Duration.fromInputUnsafe(options.timeout ?? DEFAULTS.timeout),
});

/**
 * Starts the boot sequence in the caller's scope. Routes mount once it
 * publishes `ready`; closing the scope interrupts a sequence in flight.
 */
export const makeBoot = (
  lifecycle: NodeLifecycle,
  options: BootOptions = {},
): Effect.Effect<Boot, never, Scope.Scope> =>
  Effect.gen(function* () {
    const ref = yield* SubscriptionRef.make<BootState>({ phase: "checking" });
    const lock = yield* Semaphore.make(1);
    const scope = yield* Effect.scope;
    const run = { lifecycle, options: durations(options), ref };
    const once = Effect.forkIn(
      lock.withPermitsIfAvailable(1)(sequence(run)),
      scope,
    ).pipe(Effect.asVoid);
    yield* once;
    return {
      changes: SubscriptionRef.changes(ref),
      current: SubscriptionRef.get(ref),
      restart: once,
    };
  });
