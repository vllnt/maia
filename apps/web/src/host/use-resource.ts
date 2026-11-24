"use client";

import { useMemo, useSyncExternalStore } from "react";

import type { Effect } from "effect";

import type { Connection } from "../connection";

import { useHost } from "./context";
import { type Loaded, LOADING, makeResource } from "./resource";

const loading = () => LOADING;

/**
 * Reads the Node with a program and follows its answer. Pass a program that
 * stays the same between renders (`useMemo` it on what it reads), because a
 * new program starts a new read. The server render shows `loading`.
 */
export const useResource = <TValue, TFault>(
  program: Effect.Effect<TValue, TFault, Connection>,
  onDefect: TFault,
): Loaded<TValue, TFault> => {
  const { runtime } = useHost();
  const resource = useMemo(
    () => makeResource(runtime, program, onDefect),
    [onDefect, program, runtime],
  );
  return useSyncExternalStore(resource.subscribe, resource.current, loading);
};
