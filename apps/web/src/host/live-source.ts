"use client";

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
