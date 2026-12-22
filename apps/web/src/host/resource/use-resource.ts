"use client";

import { useMemo, useSyncExternalStore } from "react";

import type { Duration, Effect, ManagedRuntime } from "effect";

import { type Connection, type Fault, retriedFault } from "../../connection";
import { useHost } from "../context";

import {
  type Loaded,
  LOADING,
  makeResource,
  type Resource,
  type Settings,
} from "./resource";

const loading = () => LOADING;

/** A followed read: what it shows now, and the call that reads again at once. */
export type Followed<TValue, TFault> = {
  readonly refresh: () => void;
  readonly state: Loaded<TValue, TFault>;
};

/** How a followed read repeats (`Settings`, without its defect fault). */
export type FollowedSettings<TValue> = Omit<
  Settings<Fault, Connection, TValue>,
  "onDefect"
>;

/**
 * The resource of a followed read. `retried` defaults to `retriedFault`, so
 * on every followed read a refusal (denied, unavailable, full) settles the
 * read and drops the value it held, while a busy Node or one that did not
 * answer keeps it.
 */
export const followedResource = <TValue, TContext>(
  runtime: ManagedRuntime.ManagedRuntime<TContext, never>,
  program: Effect.Effect<TValue, Fault, TContext>,
  { retried = retriedFault, ...settings }: Settings<Fault, TContext, TValue>,
): Resource<TValue, Fault> =>
  makeResource(runtime, program, { ...settings, retried });

/**
 * Reads the Node with a program and follows its answer. Pass a program that
 * stays the same between renders (`useMemo` it on what it reads), because a
 * new program starts a new read. With `every`, the program reads again that
 * long after each answer, and with `wake` (also kept the same between
 * renders) it reads again at each event of that stream; with `retry`, it
 * reads again that often after a failed answer `retried` names or one
 * `unsettled` names (kept the same between renders too). A refusal
 * `retried` does not name drops the value (`followedResource`). The server
 * render shows `loading`. `refresh` reads again at once, for a screen that
 * changed what it shows.
 */
export const useFollowed = <TValue>(
  program: Effect.Effect<TValue, Fault, Connection>,
  onDefect: Fault,
  settings: FollowedSettings<TValue> = {},
): Followed<TValue, Fault> => {
  const { every, retried, retry, unsettled, wake } = settings;
  const { runtime } = useHost();
  const resource = useMemo(
    () =>
      followedResource(runtime, program, {
        every,
        onDefect,
        retried,
        retry,
        unsettled,
        wake,
      }),
    [every, onDefect, program, retried, retry, runtime, unsettled, wake],
  );
  const { current, refresh, subscribe } = resource;
  const state = useSyncExternalStore(subscribe, current, loading);
  return useMemo(() => ({ refresh, state }), [refresh, state]);
};

/** What `useFollowed` shows, for a screen that never reads again on its own account. */
export const useResource = <TValue>(
  program: Effect.Effect<TValue, Fault, Connection>,
  onDefect: Fault,
  every?: Duration.Input,
): Loaded<TValue, Fault> => useFollowed(program, onDefect, { every }).state;
