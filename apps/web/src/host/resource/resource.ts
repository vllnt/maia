import {
  type Duration,
  Effect,
  Exit,
  type ManagedRuntime,
  Stream,
  SubscriptionRef,
} from "effect";

import { pageShown, ticksWhile } from "../../connection";

import { isShown, whenShown } from "./visible";

/** What a page shows of one read of the Node. */
export type Loaded<TValue, TFault> =
  | {
      /** The fault of the last read, while it failed after `value` answered. */
      readonly refreshFault?: TFault;
      readonly status: "ready";
      readonly value: TValue;
    }
  | { readonly fault: TFault; readonly status: "failed" }
  | { readonly status: "loading" };

/** How a read repeats, and the fault a bug in the read shows as. */
export type Settings<TFault, TContext = never, TValue = unknown> = {
  /** The wait after each answer before the read runs again; absent, the read runs once. */
  readonly every?: Duration.Input;
  readonly onDefect: TFault;
  /**
   * Whether a failure is worth reading again every `retry`, such as a busy
   * Node or one that did not answer; absent, every failure is. A refusal
   * that holds until a person acts (a machine or an account with no room,
   * a role that may not read) settles the read: it waits for `every` or a
   * `wake` instead (D-398), and a value the read held goes.
   */
  readonly retried?: (fault: TFault) => boolean;
  /**
   * The wait before a read whose answer did not settle (it failed, or
   * `unsettled` names its value, such as a transcript a busy Node held
   * back) runs again, and again until one settles. Absent, such a read waits
   * for the next turn of `every` or the next `wake`.
   */
  readonly retry?: Duration.Input;
  /** Whether a value the read answered still needs another read; absent, every value settles it. */
  readonly unsettled?: (value: TValue) => boolean;
  /**
   * Events that make the read run again at once, such as the page regaining
   * focus or a change the Node committed (`followChanges`). The wait of
   * `every` does not restart when one arrives. An event reads even while the
   * page hides (SYNC-HIDDEN).
   */
  readonly wake?: Stream.Stream<unknown, never, TContext>;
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
 * The state after a new answer. A refresh that fails for a moment (a fault
 * `retried` names, or any fault without it) keeps the value the page already
 * shows, so one missed read does not blank a screen, and records its fault,
 * so the page can say the Node stopped answering; the next answer clears it.
 * A refusal `retried` does not name (a role that may no longer read) drops
 * the value: the page never shows what the Node now refuses. Before the
 * first value, a failure shows.
 */
const afterAnswer = <TValue, TFault>(
  held: Loaded<TValue, TFault>,
  answer: Loaded<TValue, TFault>,
  retried: ((fault: TFault) => boolean) | undefined,
): Loaded<TValue, TFault> => {
  if (held.status !== "ready" || answer.status !== "failed") return answer;
  if (retried?.(answer.fault) === false) return answer;
  return held.refreshFault === answer.fault
    ? held
    : { ...held, refreshFault: answer.fault };
};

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

/** Which answers leave a read unsettled: a value `unsettled` names, and a failure `retried` names (every failure without it). */
type Unsettled<TValue, TFault> = {
  readonly retried?: (fault: TFault) => boolean;
  readonly unsettled?: (value: TValue) => boolean;
};

/** Whether an answer settles its read: a failure unless `retried` names its fault, a value unless `unsettled` names it. */
const settles = <TValue, TFault>(
  answer: Loaded<TValue, TFault>,
  { retried, unsettled }: Unsettled<TValue, TFault>,
): boolean => {
  if (answer.status === "failed") return retried?.(answer.fault) === false;
  return answer.status === "ready" && unsettled?.(answer.value) !== true;
};

/**
 * One pass of a read: the program, then its answer folded into the held
 * state. It answers whether the answer settled the read (`settles`).
 *
 * Passes overlap: the schedule, a wake and a refresh each start one. The
 * page drops an answer from a pass that started before the pass whose
 * answer it holds, since that answer is older, and the pass answers nothing
 * (`undefined`): the page never goes back to what the Node said before.
 */
export const stepOf = <TValue, TFault, TContext>(
  program: Effect.Effect<TValue, TFault, TContext>,
  put: Put<Loaded<TValue, TFault>>,
  unsettled: Unsettled<TValue, TFault> = {},
): Effect.Effect<boolean | undefined, never, TContext> => {
  const passes = { applied: 0, started: 0 };
  return Effect.suspend(() => {
    passes.started += 1;
    const pass = passes.started;
    return answerOf(program).pipe(
      Effect.map((answer) => {
        if (pass < passes.applied) return;
        passes.applied = pass;
        put((held) => afterAnswer(held, answer, unsettled.retried));
        return settles(answer, unsettled);
      }),
    );
  });
};

/** A read's schedule: the first pass at once, and with `every`, each later pass that long after, once the page shows. */
const scheduledOf = <TContext>(
  first: Effect.Effect<void, never, TContext>,
  shown: Effect.Effect<void, never, TContext>,
  every: Duration.Input | undefined,
) =>
  every === undefined
    ? first
    : Effect.andThen(
        first,
        Effect.forever(Effect.andThen(Effect.sleep(every), shown)),
      );

/** A pass that records whether its answer left the read open; a dropped pass leaves the record unchanged. */
const trackedOf = <TContext>(
  step: Effect.Effect<unknown, never, TContext>,
  open: SubscriptionRef.SubscriptionRef<boolean>,
) =>
  step.pipe(
    Effect.flatMap((settled) =>
      settled === undefined
        ? Effect.void
        : SubscriptionRef.set(open, settled === false),
    ),
  );

/**
 * The reads of a resource: its schedule, and the events of `wake` that run it
 * again at once.
 *
 * Policy (SYNC-HIDDEN): the first read and each woken read run at once,
 * shown or hidden, so a hidden or minimized window keeps the Node's state as
 * it changes; a read that a clock starts (`every`, `retry`) waits while the
 * page hides, so a hidden page that nothing changes sends the Node nothing.
 * A wake is an event (a change, a focus, a page shown again); a clock that
 * wakes a read must wait for a shown page itself (the change feed's ticks
 * while its stream is down do), save the poll of a Node no stream carries
 * changes from, which stands in for its changes (`changes.ts`). With `retry`, a pass that answers `false`
 * (it did not settle) reads again every `retry` while the page shows, until
 * one settles, through the same consumer as `wake`; meanwhile the retries
 * alone read and `wake` waits, so a Node that answered busy gets one read per
 * `retry`, not one per change too. While the page hides, the retries pause
 * and each `wake` reads instead.
 */
export const readsOf = <TContext>(
  step: Effect.Effect<unknown, never, TContext>,
  {
    every,
    retry,
    wake,
  }: Pick<Settings<unknown, TContext>, "every" | "retry" | "wake">,
) =>
  Effect.gen(function* () {
    const open = yield* SubscriptionRef.make(false);
    const tracked = trackedOf(step, open);
    const shown = Effect.andThen(whenShown, tracked);
    const scheduled = scheduledOf(tracked, shown, every);
    if (wake === undefined && retry === undefined) return yield* scheduled;
    return yield* Effect.all(
      [
        scheduled,
        Stream.runForEach(
          wokenOf(wake ?? Stream.empty, open, retry),
          () => tracked,
        ),
      ],
      { concurrency: 2, discard: true },
    );
  });

/**
 * The passes a read's wakes start: each event of `wake`; or with `retry`, a
 * tick every `retry` while `open` and the page shows, and each event of
 * `wake` while neither ticks.
 */
const wokenOf = <TContext>(
  wake: Stream.Stream<unknown, never, TContext>,
  open: SubscriptionRef.SubscriptionRef<boolean>,
  retry: Duration.Input | undefined,
): Stream.Stream<unknown, never, TContext> =>
  retry === undefined
    ? wake
    : Stream.merge(
        wake.pipe(
          Stream.filterEffect(() =>
            Effect.map(
              SubscriptionRef.get(open),
              (unsettled) => !unsettled || !isShown(),
            ),
          ),
        ),
        ticksWhile(
          Stream.zipLatest(SubscriptionRef.changes(open), pageShown).pipe(
            Stream.map(([unsettled, shown]) => unsettled && shown),
          ),
          retry,
        ),
      );

/**
 * A read as a resource: its program starts when the first listener
 * subscribes and stops when the last one leaves, so a component that
 * unmounts mid-read leaves no request behind. A failure becomes `failed`
 * with the program's own fault; a defect (a bug, not a failure of the Node)
 * becomes `failed` with `onDefect`, so a page never waits on a read that died.
 * With `every`, the program runs again that long after each answer, until the
 * last listener leaves; a refresh that fails for a moment keeps the last
 * value, and one `retried` does not name drops it. With
 * `wake`, it also runs again at each event of that stream.
 */
export const makeResource = <TValue, TFault, TContext>(
  runtime: ManagedRuntime.ManagedRuntime<TContext, never>,
  program: Effect.Effect<TValue, TFault, TContext>,
  {
    onDefect,
    retried,
    unsettled,
    ...repeat
  }: Settings<TFault, TContext, TValue>,
): Resource<TValue, TFault> => {
  let step: Effect.Effect<unknown, never, TContext> = Effect.void;
  const cell = store<Loaded<TValue, TFault>>(LOADING, (put) => {
    step = stepOf(program, put, { retried, unsettled });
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
