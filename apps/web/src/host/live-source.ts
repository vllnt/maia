"use client";

import type { Duration, Effect, Stream } from "effect";

import type { Connection } from "../connection";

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
  /** The wait before a failed read reads again, until one answers (`Settings.retry`). */
  readonly retry?: Duration.Input;
  readonly wake?: Stream.Stream<unknown, never, Connection>;
};

/**
 * Follows a live source: the last known value stays on screen while it reads
 * again. Keep the source the same between renders (`useMemo` it).
 */
export const useLiveSource = <TValue, TFault>({
  every,
  onDefect,
  read,
  retry,
  wake,
}: LiveSource<TValue, TFault>): Followed<TValue, TFault> =>
  useFollowed(read, onDefect, {
    ...(every === undefined ? {} : { every }),
    ...(retry === undefined ? {} : { retry }),
    ...(wake === undefined ? {} : { wake }),
  });
