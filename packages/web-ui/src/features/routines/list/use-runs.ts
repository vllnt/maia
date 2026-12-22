import { useEffect, useState } from "react";

import { attemptRead } from "@maiaos/client-core/records";
import { classifyClientError } from "@maiaos/sdk";
import { DateTime, Duration, Effect } from "effect";

import {
  type Fault,
  type HostRequest,
  launchEffect,
  useHost,
} from "../../../host/index.js";
import type { Loaded } from "../../../records/index.js";
import { listRuns, type RoutineRun } from "../operations/index.js";

/**
 * How often the runs screen reads the Node again, in seconds.
 * PENDING(#389): the Node serves the panel no observation stream yet, so no
 * change tells the screen a Routine fired, and it reads on this timer.
 */
export const RUNS_POLL_SECONDS = 10;

/** The newest runs one read asks for. */
export const RUNS_LIMIT = 50;

/** The runs one read returned, and when the screen read them. */
export type RunsSnapshot = {
  readonly items: readonly RoutineRun[];
  /** Whether the Node holds older runs than the ones listed. */
  readonly truncated: boolean;
  /** When the read ended, as an ISO timestamp. */
  readonly updatedAt: string;
};

/** The runs as a screen shows them: loading, the latest read, or why there is none. */
export type RunsState = Loaded<RunsSnapshot>;

const LOADING: RunsState = { status: "loading" };

/**
 * The screen's word for a failed read of the runs. A Node that lacks
 * `routine.runs` refuses it as `unsupported_method`, and a Node from before
 * row E rejects its request frame as `frame_invalid`: both do not serve it.
 * PENDING(DF-E): once every Node the panel reaches serves `routine.runs`, the
 * `frame_invalid` case goes and the read uses `readOnce`.
 */
export const runsFault = (error: unknown): Fault => {
  const { code, kind } = classifyClientError(error, { mutation: false });
  if (kind === "unavailable" || code === "frame_invalid") return "unavailable";
  return kind === "denied" ? "denied" : "offline";
};

const readRuns = (
  request: HostRequest,
  routineId: string | undefined,
): Effect.Effect<RunsSnapshot, Fault> =>
  attemptRead((options) =>
    listRuns(
      request,
      routineId === undefined
        ? { limit: RUNS_LIMIT }
        : { limit: RUNS_LIMIT, routineId },
      options,
    ),
  ).pipe(
    Effect.mapError(runsFault),
    Effect.flatMap((page) =>
      DateTime.now.pipe(
        Effect.map((now) => ({
          items: page.items,
          truncated: page.nextCursor !== undefined,
          updatedAt: DateTime.formatIso(now),
        })),
      ),
    ),
  );

/**
 * The program behind `useRuns`: it reports `loading`, reads the runs of every
 * Routine or of one, reports what the Node answered, and reads again every
 * `RUNS_POLL_SECONDS` until interruption ends it. A failed read replaces the
 * runs with its fault, and the next read replaces the fault.
 */
export const followRuns = (
  request: HostRequest,
  routineId: string | undefined,
  emit: (state: RunsState) => void,
): Effect.Effect<never> =>
  Effect.sync(() => {
    emit(LOADING);
  }).pipe(
    Effect.andThen(
      readRuns(request, routineId).pipe(
        Effect.match({
          onFailure: (status): RunsState => ({ status }),
          onSuccess: (value): RunsState => ({ status: "ready", value }),
        }),
        Effect.flatMap((next) =>
          Effect.sync(() => {
            emit(next);
          }),
        ),
        Effect.andThen(Effect.sleep(Duration.seconds(RUNS_POLL_SECONDS))),
        Effect.forever,
      ),
    ),
  );

/**
 * The newest runs of every Routine, or of one, for as long as the component is
 * mounted. A change of Routine shows `loading` again; unmounting interrupts
 * the program and the read in flight.
 */
export const useRuns = (routineId?: string): RunsState => {
  const { request } = useHost();
  const [state, setState] = useState<RunsState>(LOADING);
  useEffect(
    () => launchEffect(followRuns(request, routineId, setState)),
    [request, routineId],
  );
  return state;
};
