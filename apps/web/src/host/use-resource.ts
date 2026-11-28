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
 * renders) it reads again at each event of that stream; with `retry`, it
 * reads again that often after a failed answer or one `unsettled` names
 * (kept the same between renders too). The server render shows `loading`.
 * `refresh` reads again at once, for a screen that changed what it shows.
 */
export const useFollowed = <TValue, TFault>(
  program: Effect.Effect<TValue, TFault, Connection>,
  onDefect: TFault,
  settings: Omit<Settings<TFault, Connection, TValue>, "onDefect"> = {},
): Followed<TValue, TFault> => {
  const { every, retry, unsettled, wake } = settings;
  const { runtime } = useHost();
  const resource = useMemo(
    () =>
      makeResource(runtime, program, {
        every,
        onDefect,
        retry,
        unsettled,
        wake,
      }),
    [every, onDefect, program, retry, runtime, unsettled, wake],
  );
  const { current, refresh, subscribe } = resource;
  const state = useSyncExternalStore(subscribe, current, loading);
  return useMemo(() => ({ refresh, state }), [refresh, state]);
};

/** What `useFollowed` shows, for a screen that never reads again on its own account. */
export const useResource = <TValue, TFault>(
  program: Effect.Effect<TValue, TFault, Connection>,
  onDefect: TFault,
  every?: Duration.Input,
): Loaded<TValue, TFault> => useFollowed(program, onDefect, { every }).state;
