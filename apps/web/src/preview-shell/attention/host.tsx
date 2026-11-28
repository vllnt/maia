"use client";

import { useEffect, useMemo, useRef } from "react";

import { Effect, Fiber, Option, Ref } from "effect";

import { pathOf, type PreviewStore, useShellSource } from "../frame";

import { routeOfWatched, type Seen, type Watched, watchedOf } from "./changes";
import { attentionLayer, notifyChanges } from "./notices";
import { keepTabCount, waitingCountOf } from "./title";

/** Keeps "(n) " in the tab's title, n being what waits on the person. */
const useTabCount = (count: number) => {
  useEffect(() => {
    const fiber = Effect.runFork(
      keepTabCount(count).pipe(Effect.provide(attentionLayer)),
    );
    return () => {
      Effect.runFork(Fiber.interrupt(fiber));
    };
  }, [count]);
};

/**
 * Every Session of every Workspace the person belongs to, from the source's
 * last snapshot: the open Workspace's data names the others.
 */
const useWatched = (store: PreviewStore): readonly Watched[] | undefined => {
  const source = useShellSource();
  const ids = (store.data.workspaces ?? []).map(({ id }) => id).join(" ");
  const open = store.data.workspaceId;
  return useMemo(() => {
    if (source === undefined) return;
    const workspaceIds = ids === "" ? [open ?? ""] : ids.split(" ");
    return workspaceIds.flatMap((id) => watchedOf(source.dataOf(id), id));
  }, [ids, open, source]);
};

/**
 * The tab title's count and the OS notifications of the frame: both read
 * the same snapshot the rail and the panel show, so they never disagree. A
 * click on a notice brings the tab forward and opens its Session.
 */
export const AttentionHost = ({
  go,
  store,
}: {
  readonly go: (path: string) => void;
  readonly store: PreviewStore;
}) => {
  useTabCount(waitingCountOf(store.data));
  const watched = useWatched(store);
  const last = useMemo(
    () => Ref.makeUnsafe<Option.Option<Seen>>(Option.none()),
    [],
  );
  const navigate = useRef(go);
  useEffect(() => {
    navigate.current = go;
  }, [go]);
  useEffect(() => {
    if (watched === undefined) return;
    Effect.runFork(
      notifyChanges(last, watched, (each) => {
        navigate.current(pathOf(routeOfWatched(each)));
      }).pipe(Effect.provide(attentionLayer)),
    );
  }, [last, watched]);
  return null;
};
