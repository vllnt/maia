"use client";

import { useCallback, useMemo, useState } from "react";

import type { Duration, Effect, Stream } from "effect";

import type { Connection, Fault } from "../connection";

import type { Settings } from "./resource";
import { type Followed, useFollowed } from "./use-resource";

/**
 * One live read a screen follows, behind one shape: the read, how often it
 * runs again (`Schedule.spaced(every)`), and the events that run it at once.
 * A read that follows the Node's changes takes both from `followChanges`:
 * the slow safety poll and the change signals, which tick at its old
 * interval while the change stream is down. No view changes.
 */
export type LiveSource<TValue, TFault> = {
  readonly every?: Duration.Input;
  readonly onDefect: TFault;
  readonly read: Effect.Effect<TValue, TFault, Connection>;
  /** Which failures read again every `retry` and keep the held value (`Settings.retried`); absent, `retriedFault` (busy and offline). */
  readonly retried?: (fault: TFault) => boolean;
  /** The wait before a failed read reads again, until one answers (`Settings.retry`). */
  readonly retry?: Duration.Input;
  readonly wake?: Stream.Stream<unknown, never, Connection>;
};

/** The resource settings of a live source: its pace, with no field it leaves out. */
export const settingsOf = <TValue, TFault>({
  every,
  retried,
  retry,
  wake,
}: LiveSource<TValue, TFault>): Omit<
  Settings<TFault, Connection, TValue>,
  "onDefect"
> => ({
  ...(every === undefined ? {} : { every }),
  ...(retried === undefined ? {} : { retried }),
  ...(retry === undefined ? {} : { retry }),
  ...(wake === undefined ? {} : { wake }),
});

/**
 * Follows a live source: the last known value stays on screen while it reads
 * again. Keep the source the same between renders (`useMemo` it).
 */
export const useLiveSource = <TValue>(
  source: LiveSource<TValue, Fault>,
): Followed<TValue, Fault> =>
  useFollowed(source.read, source.onDefect, settingsOf(source));

/** The watch counts after a surface starts (`1`) or stops (`-1`) showing `ids`; an id no surface shows goes. */
export const countedOf = (
  counts: ReadonlyMap<string, number>,
  ids: readonly string[],
  step: -1 | 1,
): ReadonlyMap<string, number> => {
  const next = new Map(counts);
  ids.forEach((id) => {
    const count = (next.get(id) ?? 0) + step;
    if (count > 0) next.set(id, count);
    else next.delete(id);
  });
  return next;
};

/** The ids some surface shows, in a stable order, so the same set reads nothing again. */
export const useWatched = () => {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const watch = useCallback((ids: readonly string[]) => {
    setCounts((current) => countedOf(current, ids, 1));
    return () => {
      setCounts((current) => countedOf(current, ids, -1));
    };
  }, []);
  const key = [...counts.keys()].toSorted().join("\n");
  const ids = useMemo(() => (key === "" ? [] : key.split("\n")), [key]);
  return { ids, watch };
};
