"use client";

import type { Duration, Effect, Stream } from "effect";

import type { Connection } from "../connection";

import { type Followed, useFollowed } from "./use-resource";

/**
 * One live read a screen follows, behind one shape: the read, how often it
 * runs again (`Schedule.spaced(every)`), and the events that run it at once.
 * Polling sets `every`; push from the Node later sets `wake` to its event
 * stream instead, and no view changes.
 */
export type LiveSource<TValue, TFault> = {
  readonly every?: Duration.Input;
  readonly onDefect: TFault;
  readonly read: Effect.Effect<TValue, TFault, Connection>;
  readonly wake?: Stream.Stream<unknown>;
};

/**
 * Follows a live source: the last known value stays on screen while it reads
 * again. Keep the source the same between renders (`useMemo` it).
 */
export const useLiveSource = <TValue, TFault>({
  every,
  onDefect,
  read,
  wake,
}: LiveSource<TValue, TFault>): Followed<TValue, TFault> =>
  useFollowed(read, onDefect, {
    ...(every === undefined ? {} : { every }),
    ...(wake === undefined ? {} : { wake }),
  });
