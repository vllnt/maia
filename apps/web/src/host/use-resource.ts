"use client";

import { useMemo, useSyncExternalStore } from "react";

import type { Duration, Effect } from "effect";

import type { Connection } from "../connection";

import { useHost } from "./context";
import { type Loaded, LOADING, makeResource, type Settings } from "./resource";

const loading = () => LOADING;

/** A followed read: what it shows now, and the call that reads again at once. */
export type Followed<TValue, TFault> = {
  readonly refresh: () => void;
  readonly state: Loaded<TValue, TFault>;
};

/**
 * Reads the Node with a program and follows its answer. Pass a program that
 * stays the same between renders (`useMemo` it on what it reads), because a
 * new program starts a new read. With `every`, the program reads again that
 * long after each answer, and with `wake` (also kept the same between
 * renders) it reads again at each event of that stream. The server render
 * shows `loading`. `refresh` reads again at once, for a screen that changed
 * what it shows.
 */
export const useFollowed = <TValue, TFault>(
  program: Effect.Effect<TValue, TFault, Connection>,
  onDefect: TFault,
  { every, wake }: Omit<Settings<TFault>, "onDefect"> = {},
): Followed<TValue, TFault> => {
  const { runtime } = useHost();
  const resource = useMemo(
    () => makeResource(runtime, program, { every, onDefect, wake }),
    [every, onDefect, program, runtime, wake],
  );
  const state = useSyncExternalStore(
    resource.subscribe,
    resource.current,
    loading,
  );
  return useMemo(
    () => ({ refresh: resource.refresh, state }),
    [resource.refresh, state],
  );
};

/** What `useFollowed` shows, for a screen that never reads again on its own account. */
export const useResource = <TValue, TFault>(
  program: Effect.Effect<TValue, TFault, Connection>,
  onDefect: TFault,
  every?: Duration.Input,
): Loaded<TValue, TFault> => useFollowed(program, onDefect, { every }).state;
