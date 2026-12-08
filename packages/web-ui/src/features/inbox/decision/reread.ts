import { useCallback, useEffect, useMemo, useState } from "react";

import { Effect, Queue } from "effect";

import { launchEffect } from "../../../host/index.js";
import type { Loaded } from "../../../records/index.js";

/** The signal that makes the next read start now. */
export type Wake = "wake";

/** Where a read reports to, and what makes it read again. */
export type ReadSink<TValue> = {
  readonly emit: (state: Loaded<TValue>) => void;
  readonly wakeups: Queue.Dequeue<Wake>;
};

/**
 * The program behind a record a screen reads on demand: it reports
 * `loading`, runs `read`, reports what the Node answered, then runs it again
 * each time `sink.wakeups` receives an offer, until interruption ends it. It
 * does not poll.
 */
export const followRead = <TValue>(
  read: Effect.Effect<Loaded<TValue>>,
  sink: ReadSink<TValue>,
): Effect.Effect<never> =>
  Effect.sync(() => {
    sink.emit({ status: "loading" });
  }).pipe(
    Effect.andThen(
      read.pipe(
        Effect.flatMap((state) =>
          Effect.sync(() => {
            sink.emit(state);
          }),
        ),
        Effect.andThen(Queue.take(sink.wakeups)),
        Effect.forever,
      ),
    ),
  );

/** A record, and the way to read it again. */
export type Reread<TValue> = {
  /** Reads the record now: an answer the Node refused may mean it changed. */
  readonly reload: () => void;
  readonly state: Loaded<TValue>;
};

/**
 * The record `read` gives, read when the component mounts, again whenever
 * `read` changes (keep it memoized), and again on `reload`.
 */
export const useReread = <TValue>(
  read: Effect.Effect<Loaded<TValue>>,
): Reread<TValue> => {
  const [state, setState] = useState<Loaded<TValue>>({ status: "loading" });
  const wakeups = useMemo(() => Effect.runSync(Queue.sliding<Wake>(1)), []);
  useEffect(
    () => launchEffect(followRead(read, { emit: setState, wakeups })),
    [read, wakeups],
  );
  const reload = useCallback(() => {
    Queue.offerUnsafe(wakeups, "wake");
  }, [wakeups]);
  return { reload, state };
};
