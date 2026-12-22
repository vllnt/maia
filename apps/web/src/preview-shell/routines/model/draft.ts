/**
 * Pure rules of the New Routine form: what the person typed (a draft), its
 * defaults, the schedule in words beside the inputs, and the Node's refusal
 * codes in plain words. The draft keeps every field as typed; the live
 * shell turns it into the Node's create input.
 */

import type { AgentRow, PickerExecutor } from "../..";

import type { RoutineSchedule } from "./model";
import { scheduleWordsOf } from "./rules";

export type DraftScheduleKind = RoutineSchedule["kind"];

/** Who each fire runs: one of the Project's Agents, or an executor for a new Session. */
export type DraftRunner =
  | { readonly agentId: string; readonly kind: "agent" }
  | { readonly executor: string; readonly kind: "executor" };

/** The form as typed: text stays text until the live shell builds the request. */
export type RoutineDraft = {
  /** A once schedule's local date and time (`2026-11-28T09:00`). */
  readonly at: string;
  /** A cron schedule's five fields. */
  readonly cron: string;
  /** An event schedule's journal event kind (`session.completed`). */
  readonly event: string;
  /** An interval schedule's minutes, as typed. */
  readonly everyMinutes: string;
  /** `continue` sends each fire's prompt to the Agent's own chat instead of a new Session. */
  readonly mode: "continue" | "new";
  readonly name: string;
  /** Created paused: it fires after a resume and not before. */
  readonly paused: boolean;
  /** A precheck's program and its arguments, separated by spaces; empty for none. */
  readonly precheck: string;
  /** How long the precheck may run, in seconds, as typed. */
  readonly precheckSeconds: string;
  /** The Project the Routine belongs to; empty until the person picks one. */
  readonly projectId: string;
  /** The first turn of each fire. */
  readonly prompt: string;
  readonly runner?: DraftRunner;
  readonly scheduleKind: DraftScheduleKind;
  /** An interval's first fire, local date and time; empty starts it now. */
  readonly startsAt: string;
  /** A cron schedule's IANA time zone. */
  readonly timezone: string;
};

/** Weekdays at 09:00: a schedule most Routines start from. */
export const DEFAULT_CRON = "0 9 * * 1-5";
export const DEFAULT_INTERVAL_MINUTES = "60";
export const DEFAULT_PRECHECK_SECONDS = "60";

/** This browser's IANA time zone; `UTC` when it names none. */
export const localTimezoneOf = (
  format: () => Intl.ResolvedDateTimeFormatOptions = () =>
    new Intl.DateTimeFormat().resolvedOptions(),
): string => {
  try {
    const zone = format().timeZone;
    return zone === "" ? "UTC" : zone;
  } catch {
    return "UTC";
  }
};

/** Whether an Agent may run in a Project: its own, or one of a Workspace Agent's. */
const agentServes = (agent: AgentRow, projectId: string) =>
  agent.scope.kind === "project"
    ? agent.scope.projectId === projectId
    : agent.scope.projectIds.includes(projectId);

/** The Agents a Routine of the Project may run, the Project's own manager first. */
export const agentsForProject = (
  agents: readonly AgentRow[],
  projectId: string,
): readonly AgentRow[] =>
  agents
    .filter((agent) => agentServes(agent, projectId))
    .toSorted(
      (left, right) =>
        Number(right.isDefault === true) - Number(left.isDefault === true),
    );

/** Who may run a Routine's fires: the Workspace's Agents and the executors a new Session may start on. */
export type Runners = {
  readonly agents: readonly AgentRow[];
  readonly executors: readonly PickerExecutor[];
};

/** The runner a Project starts with: its first Agent, else the first executor. */
const runnerFor = (
  projectId: string,
  { agents, executors }: Runners,
): DraftRunner | undefined => {
  const [agent] = agentsForProject(agents, projectId);
  if (agent !== undefined) return { agentId: agent.id, kind: "agent" };
  const [executor] = executors;
  return executor === undefined
    ? undefined
    : { executor: executor.id, kind: "executor" };
};

/** Whether the runner still serves the Project the person picked. */
const runnerServes = (
  runner: DraftRunner | undefined,
  projectId: string,
  { agents, executors }: Runners,
) => {
  if (runner === undefined) return false;
  if (runner.kind === "executor")
    return executors.some(({ id }) => id === runner.executor);
  return agentsForProject(agents, projectId).some(
    ({ id }) => id === runner.agentId,
  );
};

/** A fresh draft: the Project the page names (none at the Workspace's level), weekdays at 09:00 in this browser's zone. */
export const draftOf = ({
  projectId = "",
  timezone,
  ...runners
}: Runners & {
  readonly projectId?: string;
  readonly timezone: string;
}): RoutineDraft => {
  const runner = runnerFor(projectId, runners);
  return {
    at: "",
    cron: DEFAULT_CRON,
    event: "",
    everyMinutes: DEFAULT_INTERVAL_MINUTES,
    mode: "new",
    name: "",
    paused: false,
    precheck: "",
    precheckSeconds: DEFAULT_PRECHECK_SECONDS,
    projectId,
    prompt: "",
    ...(runner === undefined ? {} : { runner }),
    scheduleKind: "cron",
    startsAt: "",
    timezone,
  };
};

/** The draft with another Project: its runner moves to that Project's first one when the old no longer serves it. */
export const withProject = (
  draft: RoutineDraft,
  projectId: string,
  runners: Runners,
): RoutineDraft => {
  if (runnerServes(draft.runner, projectId, runners))
    return { ...draft, projectId };
  const { runner: _old, ...rest } = draft;
  const runner = runnerFor(projectId, runners);
  return {
    ...rest,
    mode: "new",
    projectId,
    ...(runner === undefined ? {} : { runner }),
  };
};

/** A local `YYYY-MM-DDTHH:mm` as a UTC instant to the millisecond; none when it reads as no date. */
export const instantOf = (local: string): string | undefined => {
  if (local === "") return undefined;
  const time = new Date(local).getTime();
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
};

/** A whole number typed in a field; none for anything else. */
export const wholeOf = (typed: string): number | undefined =>
  /^\d+$/u.test(typed.trim()) ? Number(typed.trim()) : undefined;

/** The schedule as the Routines views name it, or what is missing for one. */
const viewScheduleOf = (
  draft: RoutineDraft,
): RoutineSchedule | { readonly missing: string } => {
  switch (draft.scheduleKind) {
    case "cron":
      return draft.cron.trim() === ""
        ? { missing: "Type a cron expression" }
        : {
            expression: draft.cron.trim(),
            kind: "cron",
            timezone: draft.timezone.trim() === "" ? "UTC" : draft.timezone,
          };
    case "interval": {
      const minutes = wholeOf(draft.everyMinutes);
      return minutes === undefined || minutes < 1
        ? { missing: "Type the minutes between fires" }
        : { kind: "interval", minutes };
    }
    case "once": {
      const at = instantOf(draft.at);
      return at === undefined
        ? { missing: "Pick a date and time" }
        : { at, kind: "once" };
    }
    case "event":
      return draft.event.trim() === ""
        ? { missing: "Type the event that fires it" }
        : { event: draft.event.trim(), kind: "event" };
  }
};

/**
 * The schedule in words beside its inputs: `Every weekday at 09:00,
 * Europe/Paris`, `Every 2 hours, starting now`, or what is still missing.
 * The Node checks the schedule itself when it previews.
 */
export const draftScheduleWordsOf = (draft: RoutineDraft): string => {
  const schedule = viewScheduleOf(draft);
  if ("missing" in schedule) return schedule.missing;
  const words = scheduleWordsOf(schedule);
  if (schedule.kind !== "interval") return words;
  const start = instantOf(draft.startsAt);
  return start === undefined
    ? `${words}, starting now`
    : `${words}, from ${start.slice(0, 10)} ${start.slice(11, 16)} UTC`;
};

/**
 * What still blocks a preview, in words; none when the draft is complete.
 * It checks what the form must name; the Node checks the rest.
 */
export const draftProblemOf = (draft: RoutineDraft): string | undefined => {
  if (draft.projectId === "") return "Pick the Project the Routine runs in.";
  if (draft.name.trim() === "") return "Name the Routine.";
  if (draft.prompt.trim() === "") return "Write what each run asks.";
  if (draft.runner === undefined)
    return "Pick the Agent or executor each run uses.";
  if (draft.mode === "continue" && draft.runner.kind !== "agent")
    return "Only an Agent's chat can carry on: pick an Agent, or start a new Session each run.";
  const schedule = viewScheduleOf(draft);
  if ("missing" in schedule) return `${schedule.missing}.`;
  if (draft.precheck.trim() !== "" && draft.scheduleKind === "event")
    return "An event Routine takes no precheck: clear it, or pick a time schedule.";
  if (
    draft.precheck.trim() !== "" &&
    wholeOf(draft.precheckSeconds) === undefined
  )
    return "Type how many seconds the precheck may run.";
  return undefined;
};

/** The Node's refusal codes of a create, in plain words. */
const REFUSAL_WORDS: Readonly<Record<string, string>> = {
  ["agent_disabled"]: "That Agent is turned off. Pick another one.",
  ["connection_disabled"]: "That Connection is turned off. Pick another one.",
  ["home_session_unavailable"]:
    "That Agent has no chat to carry on yet. Start a new Session each run instead.",
  ["invalid_request"]:
    "The Node could not take this Routine as typed. Check each field.",
  ["routine_event_unknown"]:
    "The Node knows no event of that kind. Check the event's name.",
  ["routine_interval_too_short"]:
    "This schedule fires too often for the Node. Leave more time between fires.",
  ["routine_limit_reached"]:
    "This Project holds as many Routines as the Node allows. Disable one, then try again.",
  ["routine_schedule_invalid"]:
    "The Node could not read this schedule. Check the expression, the time zone or the date.",
};

/** A refusal of a create in plain words, the Node's own words folded under them; other failures as they read. */
export const createRefusalOf = (failure: {
  readonly code?: string;
  readonly text: string;
}): { readonly detail?: string; readonly text: string } => {
  const plain =
    failure.code === undefined ? undefined : REFUSAL_WORDS[failure.code];
  return plain === undefined || plain === failure.text
    ? { text: failure.text }
    : { detail: failure.text, text: plain };
};
