import {
  type Duration,
  Effect,
  Exit,
  type ManagedRuntime,
  Schedule,
  Stream,
} from "effect";

import { whenShown } from "./visible";

/** What a page shows of one read of the Node. */
export type Loaded<TValue, TFault> =
  | { readonly fault: TFault; readonly status: "failed" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly value: TValue };

/** How a read repeats, and the fault a bug in the read shows as. */
export type Settings<TFault> = {
  /** The wait after each answer before the read runs again; absent, the read runs once. */
  readonly every?: Duration.Input;
  readonly onDefect: TFault;
  /**
   * Events that make the read run again at once, such as the page regaining
   * focus. The wait of `every` does not restart when one arrives.
   */
  readonly wake?: Stream.Stream<unknown>;
};

/** One read of the Node that React subscribes to with `useSyncExternalStore`. */
export type Resource<TValue, TFault> = {
  readonly current: () => Loaded<TValue, TFault>;
  /** Reads again now, without waiting for the next turn of the schedule. Does nothing while nobody follows. */
  readonly refresh: () => void;
  readonly subscribe: (listener: () => void) => () => void;
};

/** The state before the first answer, which the server render also shows. */
export const LOADING = { status: "loading" } as const;

/** The program's answer as the state a page shows: its value, or its own fault. */
const answerOf = <TValue, TFault, TContext>(
  program: Effect.Effect<TValue, TFault, TContext>,
) =>
  Effect.match(program, {
    onFailure: (fault): Loaded<TValue, TFault> => ({ fault, status: "failed" }),
    onSuccess: (value): Loaded<TValue, TFault> => ({ status: "ready", value }),
  });

/**
 * The state after a new answer. A refresh that fails keeps the value the page
 * already shows: one missed read does not blank a screen, and the Node's own
 * status says whether the Node answers. Before the first value, a failure shows.
 */
const afterAnswer = <TValue, TFault>(
  held: Loaded<TValue, TFault>,
  answer: Loaded<TValue, TFault>,
): Loaded<TValue, TFault> =>
  held.status === "ready" && answer.status === "failed" ? held : answer;

/** Changes a held value, and tells the listeners. */
export type Put<TValue> = (update: (held: TValue) => TValue) => void;

/**
 * A held value that React subscribes to. The first listener starts the work,
 * which returns the call that stops it; the last listener to leave stops the
 * work and resets the value. A change that lands with no listener does not apply.
 */
export const store = <TValue>(
  initial: TValue,
  work: (put: Put<TValue>) => () => void,
) => {
  const listeners = new Set<() => void>();
  let value = initial;
  let stop: (() => void) | undefined;
  const put: Put<TValue> = (update) => {
    if (listeners.size === 0) return;
    value = update(value);
    listeners.forEach((listener) => {
      listener();
    });
  };
  return {
    active: () => listeners.size > 0,
    current: () => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (listeners.size === 1) stop = work(put);
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stop?.();
        value = initial;
      };
    },
  };
};

/** One pass of a read: the program, then its answer folded into the held state. */
export const stepOf = <TValue, TFault, TContext>(
  program: Effect.Effect<TValue, TFault, TContext>,
  put: Put<Loaded<TValue, TFault>>,
): Effect.Effect<void, never, TContext> =>
  answerOf(program).pipe(
    Effect.flatMap((answer) =>
      Effect.sync(() => {
        put((held) => afterAnswer(held, answer));
      }),
    ),
  );

/**
 * The reads of a resource: its schedule, and the events of `wake` that run it
 * again at once. A repeating read waits while the page hides, so a tab in
 * the background sends the Node nothing, and reads at once when it shows
 * again; a read that runs once runs at once.
 */
export const readsOf = <TContext>(
  step: Effect.Effect<void, never, TContext>,
  { every, wake }: Pick<Settings<unknown>, "every" | "wake">,
) => {
  const scheduled =
    every === undefined
      ? step
      : Effect.repeat(Effect.andThen(whenShown, step), Schedule.spaced(every));
  return wake === undefined
    ? scheduled
    : Effect.all([scheduled, Stream.runForEach(wake, () => step)], {
        concurrency: 2,
        discard: true,
      });
};

/**
 * A read as a resource: its program starts when the first listener
 * subscribes and stops when the last one leaves, so a component that
 * unmounts mid-read leaves no request behind. A failure becomes `failed`
 * with the program's own fault; a defect (a bug, not a failure of the Node)
 * becomes `failed` with `onDefect`, so a page never waits on a read that died.
 * With `every`, the program runs again that long after each answer, until the
 * last listener leaves; a refresh that fails keeps the last value. With
 * `wake`, it also runs again at each event of that stream.
 */
export const makeResource = <TValue, TFault, TContext>(
  runtime: ManagedRuntime.ManagedRuntime<TContext, never>,
  program: Effect.Effect<TValue, TFault, TContext>,
  { onDefect, ...repeat }: Settings<TFault>,
): Resource<TValue, TFault> => {
  let step: Effect.Effect<void, never, TContext> = Effect.void;
  const cell = store<Loaded<TValue, TFault>>(LOADING, (put) => {
    step = stepOf(program, put);
    return runtime.runCallback(readsOf(step, repeat), {
      onExit: (exit) => {
        if (Exit.isFailure(exit) && !Exit.hasInterrupts(exit))
          put(() => ({ fault: onDefect, status: "failed" }));
      },
    });
  });
  return {
    current: cell.current,
    refresh: () => {
      if (cell.active()) runtime.runFork(step);
    },
    subscribe: cell.subscribe,
  };
};
