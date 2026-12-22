import type { AgentRecord, Routine, RoutineFire } from "@maiaos/sdk";

import type { AgentEntry } from "../../preview-shell/agents";
import { VIEWER_ID } from "../../preview-shell/people";
import type {
  RoutineBoard,
  RoutineEntry,
  RoutineRun,
  RoutineSchedule,
} from "../../preview-shell/routines";

import { type agentRowOf, routineRowOf } from "./catalog";

/**
 * The Agents and Routines views' entries from the Node's records: the
 * `agents.list` and `routine.list` fields those views show, and the fires of
 * `routine.runs` as runs. A field the protocol lacks stays absent.
 */

/** Who answers for an Agent, as the table names them. */
const accountableOf = (actorId: string) =>
  actorId === VIEWER_ID ? "You" : actorId;

/** One Agent as every Agents view lists it, from its record and home Session row. */
export const agentEntryOf = (
  record: AgentRecord,
  row: ReturnType<typeof agentRowOf>,
): AgentEntry => ({
  ...row,
  detail: {
    createdBy: accountableOf(record.spec.accountableActorId),
    ...(record.spec.effort === undefined ? {} : { effort: record.spec.effort }),
    enabled: record.state === "active",
    executor: record.spec.harness,
    instruction: record.spec.instruction,
    ...(record.spec.model === undefined ? {} : { model: record.spec.model }),
  },
  revision: record.revision,
});

/** The Node's schedule as the Routines views name it. */
export const scheduleOf = (schedule: Routine["schedule"]): RoutineSchedule => {
  if ("event" in schedule) return { event: schedule.event, kind: "event" };
  if ("at" in schedule) return { at: schedule.at, kind: "once" };
  if ("everyMinutes" in schedule)
    return { kind: "interval", minutes: schedule.everyMinutes };
  return {
    expression: schedule.expression,
    kind: "cron",
    timezone: schedule.timezone,
  };
};

/** How a fire reads: its outcome, then its first turn once the Session started. */
const runStatusOf = ({
  outcome,
  turnState,
}: RoutineFire): RoutineRun["status"] => {
  if (outcome === "failed") return "failed";
  if (outcome === "skipped") return "skipped";
  if (outcome === "launching" || turnState === undefined) return "running";
  if (turnState === "completed") return "done";
  return ["failed", "interrupted", "outcome-unknown"].includes(turnState)
    ? "failed"
    : "running";
};

const SUMMARY: Readonly<Record<RoutineFire["outcome"], string>> = {
  failed: "The run failed",
  launching: "Starting its Session",
  skipped: "Skipped: the last run still ran",
  started: "Started its Session",
};

const runOf = (fire: RoutineFire): RoutineRun => ({
  id: fire.id,
  routineId: fire.routineId,
  ...(fire.sessionId === undefined ? {} : { sessionId: fire.sessionId }),
  startedAt: fire.scheduledAt,
  status: runStatusOf(fire),
  summary: SUMMARY[fire.outcome],
  trigger: fire.triggerKind,
});

/** The Routines board from the Node's Routines and their newest fires, at the read's clock. */
export const routineBoardOf = (
  routines: readonly Routine[],
  fires: readonly RoutineFire[],
  {
    last,
    now,
  }: { readonly last: ReadonlyMap<string, RoutineFire>; readonly now: number },
): RoutineBoard => ({
  now: new Date(now).toISOString(),
  routines: routines.map((routine): RoutineEntry => {
    const fire = last.get(routine.id);
    return {
      ...routineRowOf(routine, {
        ...(fire === undefined ? {} : { last: fire }),
        now,
      }),
      ...(routine.nextFireAt === undefined
        ? {}
        : { nextRunAt: routine.nextFireAt }),
      revision: routine.revision,
      schedule: scheduleOf(routine.schedule),
    };
  }),
  runs: fires.map(runOf),
});
