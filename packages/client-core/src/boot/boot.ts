import {
  Clock,
  Data,
  Duration,
  Effect,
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
  readonly deadline: number;
  readonly lifecycle: NodeLifecycle;
  readonly options: Readonly<Record<keyof BootOptions, Duration.Duration>>;
  readonly ref: SubscriptionRef.SubscriptionRef<BootState>;
};

/** A failed bridge call stops the sequence rather than looping on it. */
const read = (
  effect: Effect.Effect<NodeLifecycleState, NodeLifecycleError>,
): Effect.Effect<NodeLifecycleState> =>
  effect.pipe(
    Effect.catch(() =>
      Effect.succeed<NodeLifecycleState>({
        reason: "host_unreachable",
        state: "unavailable",
      }),
    ),
  );

type Step = {
  readonly current: NodeLifecycleState;
  readonly delay: Duration.Duration;
  readonly started: boolean;
};

/**
 * One step: publish what the host said, start a stopped Node once, or
 * pause and read again until the deadline.
 */
const step = (
  run: Run,
  { current, delay, started }: Step,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const outcome = settled(current);
    if (outcome?.phase === "ready" || (outcome !== undefined && started))
      return yield* SubscriptionRef.set(run.ref, outcome);
    yield* SubscriptionRef.set(run.ref, { phase: "waiting" });
    if (outcome !== undefined)
      return yield* step(run, {
        current: yield* read(run.lifecycle.start),
        delay,
        started: true,
      });
    if ((yield* Clock.currentTimeMillis) >= run.deadline)
      return yield* SubscriptionRef.set(run.ref, {
        phase: "stopped",
        reason: "readiness_timeout",
      });
    yield* Effect.sleep(delay);
    return yield* step(run, {
      current: yield* read(run.lifecycle.status),
      delay: Duration.min(Duration.times(delay, 2), run.options.maxDelay),
      started,
    });
  });

/**
 * Status, then one automatic start when no Node runs, then status reads
 * with a growing pause until the host reports ready, stops, or the timeout
 * passes. The state follows every step, so the screen tells the truth.
 */
const sequence = (run: Omit<Run, "deadline">) =>
  Effect.gen(function* () {
    yield* SubscriptionRef.set(run.ref, { phase: "checking" });
    const deadline =
      (yield* Clock.currentTimeMillis) + Duration.toMillis(run.options.timeout);
    yield* step(
      { ...run, deadline },
      {
        current: yield* read(run.lifecycle.status),
        delay: run.options.initialDelay,
        started: false,
      },
    );
  });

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
