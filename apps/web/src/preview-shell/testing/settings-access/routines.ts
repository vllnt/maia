/**
 * Prototype Routines: the shell mock's Routines with full schedules (the
 * protocol's shapes), plus fake next runs, Projects, and a run history with
 * an outcome summary per run.
 */

import type { PreviewData } from "../..";
import type {
  RoutineBoard,
  RoutineEntry,
  RoutineRun,
  RoutineSchedule,
} from "../../routines";
import { PREVIEW_DATA } from "../workspace";

/** The time the Routines views read as now. */
export const ROUTINES_NOW = "2026-11-25T22:00:00.000Z";

const at = (minutes: number) =>
  new Date(Date.parse(ROUTINES_NOW) + minutes * 60_000).toISOString();

type Extra = {
  readonly nextIn?: number;
  readonly pausedReason?: string;
  readonly schedule: RoutineSchedule;
};

const EXTRAS: ReadonlyMap<string, Extra> = new Map<string, Extra>([
  [
    "routine-changelog",
    {
      pausedReason: "Paused until the tablet release ships",
      schedule: {
        expression: "0 9 * * 1",
        kind: "cron",
        timezone: "Europe/Paris",
      },
    },
  ],
  [
    "routine-nightly",
    {
      nextIn: 4 * 60,
      schedule: {
        expression: "0 2 * * *",
        kind: "cron",
        timezone: "Europe/Paris",
      },
    },
  ],
  [
    "routine-tag",
    {
      schedule: { event: "a release tag is pushed", kind: "event" },
    },
  ],
  [
    "routine-triage",
    {
      nextIn: 18,
      schedule: { kind: "interval", minutes: 30 },
    },
  ],
]);

const FALLBACK: Extra = { schedule: { kind: "interval", minutes: 60 } };

type RunSeed = readonly [
  routineId: string,
  minutesAgo: number,
  status: RoutineRun["status"],
  summary: string,
  durationSeconds?: number,
  trigger?: RoutineRun["trigger"],
];

const RUNS: readonly RunSeed[] = [
  ["routine-triage", 12, "done", "Answered 4 threads and opened 1 goal", 95],
  [
    "routine-triage",
    42,
    "needs-you",
    "Asked which plan keeps the 14-day trial",
    61,
  ],
  [
    "routine-nightly",
    20 * 60,
    "done",
    "All 3 builds passed; nothing to report",
    412,
  ],
  [
    "routine-triage",
    25 * 60,
    "skipped",
    "Skipped: the previous run was still going",
    0,
  ],
  [
    "routine-tag",
    26 * 60,
    "done",
    "Drafted the notes for release 1.8",
    188,
    "event",
  ],
  [
    "routine-nightly",
    44 * 60,
    "failed",
    "The tablet build failed its screenshot tests",
    530,
  ],
  [
    "routine-changelog",
    7 * 24 * 60,
    "done",
    "Posted the weekly changelog with 9 changes",
    240,
  ],
];

const runsOf = (): readonly RoutineRun[] =>
  RUNS.map(
    (
      [
        routineId,
        minutesAgo,
        status,
        summary,
        durationSeconds,
        trigger = "cron",
      ],
      index,
    ) => ({
      durationSeconds,
      id: `run-${String(index + 1)}`,
      routineId,
      sessionId: `run-${String(index + 1)}-session`,
      startedAt: at(-minutesAgo),
      status,
      summary,
      trigger: routineId === "routine-triage" ? "cron" : trigger,
    }),
  );

/** The shell mock's Routines with their schedules and runs. */
export const routineBoardOf = (data: PreviewData): RoutineBoard => ({
  now: ROUTINES_NOW,
  routines: (data.routines ?? []).map((routine): RoutineEntry => {
    const { nextIn, ...extra } = EXTRAS.get(routine.id) ?? FALLBACK;
    return {
      ...routine,
      ...extra,
      nextRunAt:
        nextIn === undefined || routine.state !== "active"
          ? undefined
          : at(nextIn),
    };
  }),
  runs: runsOf(),
});

/** The preview's Routines, built on first use so the shell's mock has loaded. */
export const routinesMockOf = () => routineBoardOf(PREVIEW_DATA);
