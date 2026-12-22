import type {
  AgentRecord,
  ConnectionUsageShowResult,
  Routine,
  RoutineFire,
} from "@maiaos/sdk";

import type {
  AgentRow,
  AgentState,
  AgentWaiting,
  RoutineRow,
  RoutineScheduleKind,
  UsageMeter,
} from "../../preview-shell";
import { relativeAge, type SessionEntry, spanText } from "../../session-state";
import { glyphOf, statusLineOf, viewStatusOf } from "../rows";

/** What an Agent is doing, read from its home Session; none reads as idle. */
const agentStateOf = (home: SessionEntry | undefined): AgentState => {
  if (home === undefined) return "idle";
  const status = viewStatusOf(home);
  if (status === "needs-you" || status === "failed") return "needs-you";
  return status === "running" ? "working" : "idle";
};

/** Why an Agent's home Session waits on the person, as a spread; none when it does not. */
const waitingOf = (home: SessionEntry | undefined) => {
  if (home === undefined) return {};
  const status = viewStatusOf(home);
  if (status !== "needs-you" && status !== "failed") return {};
  const waiting: AgentWaiting = {
    line: statusLineOf(home),
    tone: status === "failed" ? "failed" : "needs-you",
  };
  return { waiting };
};

/** The first non-empty line of an Agent's instruction: what the Agent does. */
const aboutOf = (instruction: string): string | undefined =>
  instruction
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "");

/**
 * One Agent of a Project as the rail lists it. Every Agent belongs to one
 * Project today (Workspace Agents are runtime ask R-AG1); its state comes
 * from its home Session when the page read it.
 */
export const agentRowOf = (
  record: AgentRecord,
  home?: SessionEntry,
): AgentRow => {
  const about = aboutOf(record.spec.instruction);
  return {
    ...(about === undefined ? {} : { about }),
    ...(record.spec.homeSessionId === undefined
      ? {}
      : { homeSessionId: record.spec.homeSessionId }),
    id: record.id,
    name: record.spec.name,
    scope: { kind: "project", projectId: record.projectId },
    state: agentStateOf(home),
    ...waitingOf(home),
  };
};

const durationOf = (minutes: number): string => {
  if (minutes % (24 * 60) === 0) return `${String(minutes / (24 * 60))}d`;
  return minutes % 60 === 0
    ? `${String(minutes / 60)}h`
    : `${String(minutes)}m`;
};

/** How a Routine fires, as the protocol names its schedule, and the short form the rail shows. */
const scheduleOf = (schedule: Routine["schedule"]): RoutineRow["schedule"] => {
  if ("event" in schedule)
    return { kind: "event", summary: `On ${schedule.event}` };
  if ("at" in schedule)
    return {
      kind: "once",
      summary: `Once ${schedule.at.slice(0, 16).replace("T", " ")}`,
    };
  if ("everyMinutes" in schedule)
    return {
      kind: "interval",
      summary: `Every ${durationOf(schedule.everyMinutes)}`,
    };
  return {
    kind: "cron" satisfies RoutineScheduleKind,
    summary: `${schedule.expression} (${schedule.timezone})`,
  };
};

const RUN_STATUS: Readonly<
  Record<RoutineFire["outcome"], NonNullable<RoutineRow["lastRun"]>["status"]>
> = {
  failed: "failed",
  launching: "running",
  skipped: "skipped",
  started: "passed",
};

/** The next fire in words, from the clock `now`: `in 2h`, or `now` once due. */
const nextRunOf = (nextFireAt: string, now: number) => {
  const span = spanText(Date.parse(nextFireAt) - now);
  return span === "now" ? span : `in ${span}`;
};

/**
 * One Routine as the rail, the Routines page and Home list it, with its next
 * fire (`nextFireAt`, present while a time schedule is active) and its last
 * run when the page read one (`routine.runs`).
 */
export const routineRowOf = (
  routine: Routine,
  { last, now }: { readonly last?: RoutineFire; readonly now: number },
): RoutineRow => ({
  ...(routine.template.agentId === undefined
    ? {}
    : { agentId: routine.template.agentId }),
  id: routine.id,
  ...(last === undefined
    ? {}
    : {
        lastRun: {
          age: relativeAge(last.scheduledAt, now),
          status: RUN_STATUS[last.outcome],
        },
      }),
  name: routine.name,
  ...(routine.nextFireAt === undefined
    ? {}
    : { nextRun: nextRunOf(routine.nextFireAt, now) }),
  projectId: routine.template.projectId,
  schedule: scheduleOf(routine.schedule),
  state: routine.state,
});

/** Each Routine's newest fire, from a page of fires listed newest first. */
export const lastFiresOf = (
  fires: readonly RoutineFire[],
): ReadonlyMap<string, RoutineFire> =>
  new Map(fires.toReversed().map((fire) => [fire.routineId, fire]));

/**
 * One account's usage meter: the tightest window, because that one pauses
 * the work. No window (the account reports none, or its usage is
 * unavailable) shows no percent.
 */
export const meterOf = ({
  connection,
}: ConnectionUsageShowResult): UsageMeter => {
  const used = (connection.usage?.windows ?? []).map(
    ({ usedPercent }) => usedPercent,
  );
  return {
    executorId: connection.executor,
    icon: glyphOf(connection.executor),
    id: connection.connectionId,
    label: connection.name,
    ...(used.length === 0 ? {} : { percent: Math.max(...used) }),
  };
};

/**
 * The executor a Session the shell starts runs on: the one of the first
 * account the Node lists. With none listed, the Node picks. The shell names
 * one because the Node otherwise starts its own default executor, which may
 * not run on that Node, and the start waits for it.
 */
export const executorOf = (
  usage: readonly ConnectionUsageShowResult[] = [],
): string | undefined => usage[0]?.connection.executor;
