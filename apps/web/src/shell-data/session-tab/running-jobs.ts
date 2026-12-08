"use client";

import { useMemo } from "react";

import { Effect } from "effect";

import type { Fault } from "../../connection";
import {
  type LiveSource,
  shownAgain,
  useLiveSource,
  whenShown,
} from "../../host";

import { readRunningJobs } from "./background";

/** What a row that shows no working Session reads: nothing, once, with no clock. */
const NONE: LiveSource<number, Fault> = {
  onDefect: "offline",
  read: Effect.succeed(0),
};

/**
 * A Session row's count of running background jobs: read while the row
 * shows a working Session, at once when it starts working and every 30
 * seconds after, and never for a row that passes no Session.
 */
export const useLiveRunningJobs = (
  sessionId: string | undefined,
): number | undefined => {
  const source = useMemo(
    (): LiveSource<number, Fault> =>
      sessionId === undefined
        ? NONE
        : {
            every: "30 seconds",
            onDefect: "offline",
            read: Effect.andThen(whenShown, readRunningJobs(sessionId)),
            wake: shownAgain,
          },
    [sessionId],
  );
  const { state } = useLiveSource(source);
  return state.status === "ready" ? state.value : undefined;
};
