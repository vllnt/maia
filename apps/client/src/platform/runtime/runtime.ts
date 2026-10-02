import {
  type Effect,
  Exit,
  Fiber,
  FiberSet,
  Layer,
  ManagedRuntime,
  Scope,
} from "effect";

/**
 * The renderer's one Effect runtime. React hooks, event handlers and vendor
 * callbacks run every program through the functions below.
 */
const clientRuntime = ManagedRuntime.make(Layer.empty);

export type LaunchOptions<TValue, TError> = {
  readonly onExit?: (exit: Exit.Exit<TValue, TError>) => void;
  readonly signal?: AbortSignal;
};

/**
 * Starts `effect` and returns the function that interrupts it, the shape a
 * React effect cleanup expects. `onExit` sees every outcome, interruption
 * included; an aborted `signal` interrupts the program.
 */
export const launchEffect = <TValue, TError>(
  effect: Effect.Effect<TValue, TError>,
  options?: LaunchOptions<TValue, TError>,
): (() => void) => {
  const interrupt = clientRuntime.runCallback(effect, {
    onExit: (exit) => {
      options?.onExit?.(exit);
    },
    ...(options?.signal === undefined ? {} : { signal: options.signal }),
  });
  return () => {
    interrupt();
  };
};

/** Starts `effect` and returns its fiber, for an owner that keeps it. */
export const forkEffect = <TValue, TError>(
  effect: Effect.Effect<TValue, TError>,
): Fiber.Fiber<TValue, TError> => clientRuntime.runFork(effect);

/** Interrupts a fiber without waiting for its finalizers. */
export const interruptFiber = (fiber: Fiber.Fiber<unknown, unknown>): void => {
  clientRuntime.runFork(Fiber.interrupt(fiber));
};

/** Runs a synchronous program, for a callback that must answer at once. */
export const runEffectSync = <TValue, TError>(
  effect: Effect.Effect<TValue, TError>,
): TValue => clientRuntime.runSync(effect);

/** Runs `effect` for a vendor or SDK contract that takes a Promise. */
export const runEffectPromise = <TValue, TError>(
  effect: Effect.Effect<TValue, TError>,
): Promise<TValue> => clientRuntime.runPromise(effect);

/** Programs owned by one mounted component; `dispose` interrupts them all. */
export type EffectOwner = {
  readonly dispose: () => void;
  readonly run: (effect: Effect.Effect<unknown, unknown>) => void;
};

export const makeEffectOwner = (): EffectOwner => {
  const scope = clientRuntime.runSync(Scope.make());
  const run = clientRuntime.runSync(
    Scope.provide(FiberSet.makeRuntime(), scope),
  );
  return {
    dispose: () => {
      clientRuntime.runFork(Scope.close(scope, Exit.void));
    },
    run: (effect) => {
      run(effect);
    },
  };
};
