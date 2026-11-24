import { Effect, Exit, type ManagedRuntime } from "effect";

/** What a page shows of one read of the Node. */
export type Loaded<TValue, TFault> =
  | { readonly fault: TFault; readonly status: "failed" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly value: TValue };

/** One read of the Node that React subscribes to with `useSyncExternalStore`. */
export type Resource<TValue, TFault> = {
  readonly current: () => Loaded<TValue, TFault>;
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

/** What an exit leaves on the page: the answer, the defect fault for a bug, nothing for an interrupt. */
const settled = <TValue, TFault>(
  exit: Exit.Exit<Loaded<TValue, TFault>>,
  onDefect: TFault,
): Loaded<TValue, TFault> | undefined => {
  if (Exit.isSuccess(exit)) return exit.value;
  return Exit.hasInterrupts(exit)
    ? undefined
    : { fault: onDefect, status: "failed" };
};

/** Listeners that start the work with the first one and stop it with the last one to leave. */
const followers = (start: (notify: () => void) => void, stop: () => void) => {
  const listeners = new Set<() => void>();
  const notify = () => {
    listeners.forEach((listener) => {
      listener();
    });
  };
  return (listener: () => void) => {
    listeners.add(listener);
    if (listeners.size === 1) start(notify);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) stop();
    };
  };
};

/**
 * A read as a resource: its program starts when the first listener
 * subscribes and stops when the last one leaves, so a component that
 * unmounts mid-read leaves no request behind. A failure becomes `failed`
 * with the program's own fault; a defect (a bug, not a failure of the Node)
 * becomes `failed` with `onDefect`, so a page never waits on a read that died.
 */
export const makeResource = <TValue, TFault, TContext>(
  runtime: ManagedRuntime.ManagedRuntime<TContext, never>,
  program: Effect.Effect<TValue, TFault, TContext>,
  onDefect: TFault,
): Resource<TValue, TFault> => {
  let state: Loaded<TValue, TFault> = LOADING;
  let interrupt: (() => void) | undefined;
  const subscribe = followers(
    (notify) => {
      interrupt = runtime.runCallback(answerOf(program), {
        onExit: (exit) => {
          state = settled(exit, onDefect) ?? state;
          notify();
        },
      });
    },
    () => {
      interrupt?.();
      interrupt = undefined;
      state = LOADING;
    },
  );
  return { current: () => state, subscribe };
};
