/**
 * The Routines view model. The schedule kinds (a cron expression in an IANA
 * time zone, an interval, an event, one instant), the states and a fire's
 * trigger and outcome mirror `packages/protocol/src/routine`; a run's
 * `summary`, `durationSeconds` and the Session status it shows have no
 * protocol field yet and come from mock data.
 */

import type { RoutineRow } from "../..";

export type RoutineSchedule =
  /** One UTC instant. */
  | { readonly at: string; readonly kind: "once" }
  | { readonly event: string; readonly kind: "event" }
  | {
      readonly expression: string;
      readonly kind: "cron";
      readonly timezone: string;
    }
  | { readonly kind: "interval"; readonly minutes: number };

/** How a run reads: its Session's state once it started. */
export type RoutineRunStatus =
  "done" | "failed" | "needs-you" | "running" | "skipped";

export type RoutineRun = {
  /** Prototype. */
  readonly durationSeconds?: number;
  readonly id: string;
  readonly routineId: string;
  /** The Session the run started (a run is a Session). */
  readonly sessionId?: string;
  /** ISO time. */
  readonly startedAt: string;
  readonly status: RoutineRunStatus;
  /** Prototype: one line on what the run did. */
  readonly summary: string;
  /** The protocol trigger kinds; Run now is `manual`. */
  readonly trigger: "cron" | "event" | "manual" | "webhook";
};

export type RoutineEntry = Omit<RoutineRow, "schedule"> & {
  /** Prototype: the next fire. ISO time; absent for events and paused Routines. */
  readonly nextRunAt?: string;
  /** What paused the Routine. */
  readonly pausedReason?: string;
  /** The Routine's revision, as the Node last listed it. */
  readonly revision?: string;
  readonly schedule: RoutineSchedule;
};

export type RoutineBoard = {
  readonly now: string;
  readonly routines: readonly RoutineEntry[];
  /** Newest first. */
  readonly runs: readonly RoutineRun[];
};

export type RoutineTab = "history" | "scheduled";

/** The segmented filter of the Scheduled tab: paused includes disabled. */
export type RoutineStateFilter = "active" | "paused";
