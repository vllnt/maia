"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";

import { Effect, Fiber, Stream, SubscriptionRef } from "effect";

import { type UpdateCard, useHost } from "../../host";

import { ShellUpdateCard, type UpdateCardActions } from "./card";

const NONE: UpdateCard = { kind: "none" };

const noCard = () => NONE;

const leave = () => {
  // A browser has no shell to update.
};

/** The update card of a page a shell hosts, at each change; `none` in a browser. */
const useUpdateCard = (): UpdateCard => {
  const { runtime, shell } = useHost();
  const update = shell?.update;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (update === undefined) return leave;
      const fiber = runtime.runFork(
        Stream.runForEach(SubscriptionRef.changes(update.state), () =>
          Effect.sync(listener),
        ),
      );
      return () => {
        runtime.runFork(Fiber.interrupt(fiber));
      };
    },
    [runtime, update],
  );
  return useSyncExternalStore(
    subscribe,
    () =>
      update === undefined
        ? NONE
        : Effect.runSync(SubscriptionRef.get(update.state)),
    noCard,
  );
};

/** The buttons' programs, run in the page's runtime. */
const useUpdateActions = (): UpdateCardActions => {
  const { runtime, shell } = useHost();
  const update = shell?.update;
  return useMemo(
    () => ({
      onLater: () => {
        if (update !== undefined) runtime.runFork(update.later);
      },
      onNow: () => {
        if (update !== undefined) runtime.runFork(update.apply("now"));
      },
      onWhenIdle: () => {
        if (update !== undefined) runtime.runFork(update.apply("idle"));
      },
    }),
    [runtime, update],
  );
};

/** The shell's update card, live: nothing in a browser or while no update is ready. */
export const LiveUpdateCard = () => (
  <ShellUpdateCard actions={useUpdateActions()} card={useUpdateCard()} />
);
