/**
 * Pure rules of the Routines views: a schedule in words, the state counts,
 * the next-run wording and what Run now and the switch change.
 */

import type {
  RoutineBoard,
  RoutineEntry,
  RoutineRun,
  RoutineSchedule,
  RoutineStateFilter,
} from "./model";

const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const pad = (value: string) => value.padStart(2, "0");

const isNumber = (value: string) => /^\d+$/u.test(value);

/** The days part of a cron expression in words; undefined for anything but a plain day list. */
const daysOf = (days: string): string | undefined => {
  if (days === "*") return "Every day";
  if (days === "1-5") return "Every weekday";
  if (days === "0,6" || days === "6,0") return "Every weekend day";
  const list = days.split(",");
  if (!list.every(isNumber)) return undefined;
  const names = list.map((day) => DAY_NAMES[Number(day) % 7] ?? day);
  return names.length === 1
    ? `Every ${names[0] ?? ""}`
    : `Every ${names.join(", ")}`;
};

/**
 * A cron expression in words when it fires at one time of day on a day list
 * (`30 7 * * 1-5` -> `Every weekday at 07:30`); the expression itself otherwise.
 */
export const cronWordsOf = (expression: string): string => {
  const [minute = "", hour = "", dayOfMonth = "", month = "", days = ""] =
    expression.split(" ");
  const when = daysOf(days);
  if (
    !isNumber(minute) ||
    !isNumber(hour) ||
    dayOfMonth !== "*" ||
    month !== "*" ||
    when === undefined
  )
    return `Cron ${expression}`;
  return `${when} at ${pad(hour)}:${pad(minute)}`;
};

const intervalWordsOf = (minutes: number) => {
  if (minutes % 1440 === 0)
    return minutes === 1440
      ? "Every day"
      : `Every ${String(minutes / 1440)} days`;
  if (minutes % 60 === 0)
    return minutes === 60
      ? "Every hour"
      : `Every ${String(minutes / 60)} hours`;
  return minutes === 1 ? "Every minute" : `Every ${String(minutes)} minutes`;
};

/** A schedule as a sentence with its time zone: `Every weekday at 09:00, Europe/Paris`. */
export const scheduleWordsOf = (schedule: RoutineSchedule): string => {
  switch (schedule.kind) {
    case "cron":
      return `${cronWordsOf(schedule.expression)}, ${schedule.timezone}`;
    case "interval":
      return intervalWordsOf(schedule.minutes);
    case "event":
      return `When ${schedule.event}`;
    case "once":
      return `Once on ${schedule.at.slice(0, 10)} at ${schedule.at.slice(11, 16)} UTC`;
  }
};

/** Active, and Paused with Disabled. */
export const stateFilterOf = (routine: RoutineEntry): RoutineStateFilter =>
  routine.state === "active" ? "active" : "paused";

export const stateCountsOf = (routines: readonly RoutineEntry[]) => ({
  active: routines.filter((routine) => stateFilterOf(routine) === "active")
    .length,
  paused: routines.filter((routine) => stateFilterOf(routine) === "paused")
    .length,
});

type StateCounts = ReturnType<typeof stateCountsOf>;

/** The filter the page opens on until the person picks one: Active, unless no Routine runs and some wait paused. */
export const openingStateOf = (counts: StateCounts): RoutineStateFilter =>
  counts.active === 0 && counts.paused > 0 ? "paused" : "active";

/**
 * What an empty filter says when the other filter has Routines, such as
 * `No active Routines · 98 paused`, with the filter that shows them; none
 * when neither has any.
 */
export const emptyStateOf = (
  counts: StateCounts,
  state: RoutineStateFilter,
):
  undefined | { readonly other: RoutineStateFilter; readonly text: string } => {
  const other = state === "active" ? "paused" : "active";
  return counts[state] > 0 || counts[other] === 0
    ? undefined
    : {
        other,
        text: `No ${state} Routines · ${String(counts[other])} ${other}`,
      };
};

const MINUTE = 60_000;

/** `in 3h`, `in 20m`, `in 2d`; `now` once due. */
export const untilOf = (iso: string, nowIso: string) => {
  const minutes = Math.ceil((Date.parse(iso) - Date.parse(nowIso)) / MINUTE);
  if (minutes <= 0) return "now";
  if (minutes < 60) return `in ${String(minutes)}m`;
  const hours = Math.round(minutes / 60);
  return hours < 24
    ? `in ${String(hours)}h`
    : `in ${String(Math.round(hours / 24))}d`;
};

/** `45s`, `3m 20s`, `1h 5m`. */
export const durationOf = (seconds: number) => {
  if (seconds < 60) return `${String(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)}m ${String(seconds % 60)}s`;
  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60)}m`;
};

/** A Routine's newest run. */
export const lastRunOf = (
  board: RoutineBoard,
  routineId: string,
): RoutineRun | undefined =>
  board.runs.find((run) => run.routineId === routineId);

/** A run status in words. */
export const runStatusLabelOf = (status: RoutineRun["status"]): string => {
  switch (status) {
    case "done":
      return "Done";
    case "failed":
      return "Failed";
    case "needs-you":
      return "Needs you";
    case "running":
      return "Running";
    case "skipped":
      return "Skipped";
  }
};

/** The count of failed runs in a row that flags a Routine. */
export const FAILED_STREAK = 3;
/** Runs above this count within the last hour flag a Routine as firing too often. */
export const HOURLY_RUNS_LIMIT = 6;
const HOUR = 60 * MINUTE;

/**
 * What a person should look at on a Routine, from its runs (newest first):
 * its last three runs all failed, or it ran more than six times in the
 * last hour. None when it looks healthy.
 */
export const routineAlarmOf = (
  runs: readonly RoutineRun[],
  routineId: string,
  nowIso: string,
): string | undefined => {
  const own = runs.filter((run) => run.routineId === routineId);
  const latest = own.slice(0, FAILED_STREAK);
  if (
    latest.length === FAILED_STREAK &&
    latest.every(({ status }) => status === "failed")
  )
    return `Failed ${String(FAILED_STREAK)} runs in a row`;
  const now = Date.parse(nowIso);
  const lastHour = own.filter(
    ({ startedAt }) => now - Date.parse(startedAt) <= HOUR,
  ).length;
  return lastHour > HOURLY_RUNS_LIMIT
    ? `Ran ${String(lastHour)} times in the last hour`
    : undefined;
};

/**
 * A Routine's own page: under its Project when the list was the Project's,
 * else in the Workspace.
 */
export const routineHrefOf = (
  workspaceId: string,
  routineId: string,
  projectId?: string,
) =>
  [
    "/preview/w",
    workspaceId,
    ...(projectId === undefined ? [] : ["p", projectId]),
    "routines",
    routineId,
  ]
    .map((part, index) => (index === 0 ? part : encodeURIComponent(part)))
    .join("/");

/** The search parameter that opens a page's New Routine form (`?new=1`). */
export const NEW_ROUTINE_PARAMETER = "new";

/** A page's address with its New Routine form open, after any query it holds. */
export const newRoutinePathOf = (path: string) =>
  `${path}${path.includes("?") ? "&" : "?"}${NEW_ROUTINE_PARAMETER}=1`;

/** The id of a Project Home's Routines section, which `p/<id>/routines` scrolls to. */
export const ROUTINES_ANCHOR = "routines";

/**
 * The Project a Routine belongs to when the address names another
 * one (`p/<other>/routines/<id>`), so the page can move to its real
 * address; none when the address names its Project or none at all.
 */
export const misplacedProjectOf = (
  routine: { readonly projectId: string },
  addressProjectId?: string,
): string | undefined =>
  addressProjectId === undefined || routine.projectId === addressProjectId
    ? undefined
    : routine.projectId;

/**
 * What a Routines page lists: the Routines of one Project (the Workspace's
 * when the caller names none), their ids, their runs and their state counts.
 */
export const listedOf = (board: RoutineBoard, projectId?: string) => {
  const routines = routinesInProject(board.routines, projectId);
  const routineIds = routines.map(({ id }) => id);
  return {
    counts: stateCountsOf(routines),
    routineIds,
    routines,
    runs: board.runs.filter((run) => routineIds.includes(run.routineId)),
  };
};

/** The Routines of one Project; every Routine when the caller names none. */
export const routinesInProject = <
  TRoutine extends { readonly projectId: string },
>(
  routines: readonly TRoutine[],
  projectId?: string,
): readonly TRoutine[] =>
  projectId === undefined
    ? routines
    : routines.filter((routine) => routine.projectId === projectId);
