"use client";

import { cn } from "@vllnt/ui";
import { Pause, Play, Zap } from "lucide-react";

import { AsciiSpinner } from "../ascii";
import { AgentFace, ageOf } from "../goals";
import { ShellLink as Link } from "../navigation";
import { FlowDialog, FlowOutcome } from "../node-flow";
import { ActionButton } from "../settings";

import { routineChange, type RoutineRequest } from "./actions";
import type { RoutineBoard, RoutineEntry, RoutineRun } from "./model";
import {
  durationOf,
  lastRunOf,
  routineAlarmOf,
  routineHrefOf,
  runStatusLabelOf,
  scheduleWordsOf,
  untilOf,
} from "./rules";
import { useRoutineBoard } from "./store";

import type { AgentRow } from "..";

export const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
const NAME =
  "truncate text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))]";
/** A run's Routine name, cut to the row; the title keeps the whole name. */
const RunName = ({ name }: { readonly name: string }) => (
  <span className={NAME} title={name}>
    {name}
  </span>
);

const FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]";
const BUTTON = cn(
  "inline-flex h-7 shrink-0 items-center gap-x-1.5 rounded-[0.4375rem] border border-[oklch(var(--shell-divider))] px-2.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))] hover:bg-[oklch(var(--shell-row-hover))] disabled:cursor-not-allowed disabled:opacity-50",
  FOCUS,
);

/**
 * A status pill shows its colour in the text and a tinted border on the
 * row's own fill: status text on a tint of itself fell under 4.5:1 in the
 * light theme (green on its 14% tint read 4.1:1).
 */
const STATUS_TONES: Readonly<Record<RoutineRun["status"], string>> = {
  done: "border-[oklch(var(--status-done)/0.45)] text-[oklch(var(--status-done))]",
  failed:
    "border-[oklch(var(--status-failed)/0.45)] text-[oklch(var(--status-failed))]",
  "needs-you":
    "border-[oklch(var(--status-needs-you)/0.45)] text-[oklch(var(--status-needs-you))]",
  running:
    "border-transparent bg-[oklch(var(--shell-bubble-bg))] text-[oklch(var(--shell-text-primary))]",
  skipped:
    "border-transparent bg-[oklch(var(--shell-bubble-bg))] text-[oklch(var(--shell-text-muted))]",
};

export const RunStatusPill = ({
  status,
}: {
  readonly status: RoutineRun["status"];
}) => (
  <span
    className={cn(
      "inline-flex h-5 shrink-0 items-center rounded-full border px-2 text-[length:var(--shell-fs-meta)] leading-none",
      STATUS_TONES[status],
    )}
  >
    {status === "running" ? (
      <span aria-hidden="true" className="mr-1.5">
        <AsciiSpinner label="Running" motion="run" />
      </span>
    ) : null}
    {runStatusLabelOf(status)}
  </span>
);

type Names = {
  readonly agents: readonly AgentRow[];
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  /** The Workspace whose Routine pages the names link to; plain text without it. */
  readonly workspaceId?: string;
};

const Chips = ({
  agents,
  projects,
  routine,
}: Names & { readonly routine: RoutineEntry }) => {
  const agent = agents.find(({ id }) => id === routine.agentId);
  const project = projects.find(({ id }) => id === routine.projectId);
  return (
    <span className={cn(META, "flex min-w-0 items-center gap-x-2")}>
      {agent === undefined ? null : (
        <span className="flex min-w-0 items-center gap-x-1.5">
          <AgentFace agent={agent} />
          <span className="truncate" title={agent.name}>
            {agent.name}
          </span>
        </span>
      )}
      {project === undefined ? null : (
        <span
          className="truncate rounded-full bg-[oklch(var(--shell-bubble-bg))] px-2"
          title={project.name}
        >
          {project.name}
        </span>
      )}
    </span>
  );
};

/** A Routine's name and state, the schedule in words, what paused it, and its chips. */
const RoutineSummary = ({
  compact,
  routine,
  ...names
}: Names & { readonly compact: boolean; readonly routine: RoutineEntry }) => {
  const active = routine.state === "active";
  return (
    <span className="flex min-w-0 flex-1 basis-56 flex-col gap-y-0.5">
      <span className="flex min-w-0 items-center gap-x-2">
        {names.workspaceId === undefined ? (
          <span className={NAME} title={routine.name}>
            {routine.name}
          </span>
        ) : (
          <Link
            className={cn(
              NAME,
              FOCUS,
              "rounded-[var(--radius-control)] hover:underline",
            )}
            href={routineHrefOf(names.workspaceId, routine.id)}
            title={routine.name}
          >
            {routine.name}
          </Link>
        )}
        {active ? null : (
          <span
            className={cn(
              META,
              "shrink-0 rounded-full bg-[oklch(var(--shell-bubble-bg))] px-2",
            )}
          >
            {routine.state === "disabled" ? "Disabled" : "Paused"}
          </span>
        )}
      </span>
      <span
        className={cn(META, "truncate")}
        title={scheduleWordsOf(routine.schedule)}
      >
        {scheduleWordsOf(routine.schedule)}
      </span>
      {active || routine.pausedReason === undefined ? null : (
        <span
          className={cn(META, "truncate text-[oklch(var(--shell-text-muted))]")}
          title={routine.pausedReason}
        >
          {routine.pausedReason}
        </span>
      )}
      {compact ? null : <Chips {...names} routine={routine} />}
    </span>
  );
};

const BUSY = new Set(["confirming", "previewing"]);

/**
 * A Routine's controls, each through the Node: Pause or Resume (a direct
 * operation with a receipt), Run now… and Disable… (previewed, then
 * confirmed). A disabled Routine offers none: the Node never turns it on
 * again. The Node's receipt or refusal shows under the row.
 */
export const RoutineControls = ({
  routine,
}: {
  readonly routine: RoutineEntry;
}) => {
  const flow = routineChange.useChange();
  if (routine.state === "disabled") return null;
  const busy = BUSY.has(flow.state.step);
  const ask = (kind: RoutineRequest["kind"]) => () => {
    flow.ask({ kind, routineId: routine.id });
  };
  const paused = routine.state === "paused";
  return (
    <>
      <span className="flex shrink-0 flex-wrap items-center gap-2">
        <button
          aria-label={`${paused ? "Resume" : "Pause"} ${routine.name}`}
          className={BUTTON}
          disabled={busy}
          onClick={ask(paused ? "resume" : "pause")}
          type="button"
        >
          {paused ? (
            <Play aria-hidden="true" className="h-3 w-3" strokeWidth={1.5} />
          ) : (
            <Pause aria-hidden="true" className="h-3 w-3" strokeWidth={1.5} />
          )}
          {paused ? "Resume" : "Pause"}
        </button>
        <button
          aria-label={`Run ${routine.name} now…`}
          className={BUTTON}
          disabled={busy || paused}
          onClick={ask("run")}
          title={paused ? "Resume the Routine first" : "Start a run now"}
          type="button"
        >
          <Zap aria-hidden="true" className="h-3 w-3" strokeWidth={1.5} />
          Run now…
        </button>
        <button
          aria-label={`Disable ${routine.name}…`}
          className={cn(BUTTON, "border-transparent")}
          disabled={busy}
          onClick={ask("disable")}
          type="button"
        >
          Disable…
        </button>
      </span>
      <FlowOutcome className="basis-full" state={flow.state} />
      <FlowDialog controls={flow} label="Confirm" />
    </>
  );
};

/** What to look at on a Routine (failing runs, firing too often), in the status colour. */
export const AlarmPill = ({ text }: { readonly text: string }) => (
  <span
    className={cn(
      "inline-flex h-5 shrink-0 items-center rounded-full border px-2 text-[length:var(--shell-fs-meta)] leading-none",
      STATUS_TONES.failed,
    )}
    role="status"
  >
    {text}
  </span>
);

/** One Routine (56 px+): name and state, the schedule in words, its Agent and Project, last and next run, and its controls. */
const RoutineItem = ({
  compact,
  routine,
  ...names
}: Names & { readonly compact: boolean; readonly routine: RoutineEntry }) => {
  const { board } = useRoutineBoard();
  const last = lastRunOf(board, routine.id);
  const alarm = routineAlarmOf(board.runs, routine.id, board.now);
  return (
    <li
      className={cn(
        "flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--shell-rail-row-radius)] px-[var(--shell-thread-row-pad-x)] py-2 hover:bg-[oklch(var(--shell-row-hover))]",
      )}
    >
      <RoutineSummary {...names} compact={compact} routine={routine} />
      {alarm === undefined ? null : <AlarmPill text={alarm} />}
      <span
        className={cn(META, "flex shrink-0 flex-col items-end tabular-nums")}
      >
        <span className="flex items-center gap-x-1.5">
          {last === undefined
            ? "Never ran"
            : `${ageOf(last.startedAt, board.now)} ago`}
          {last === undefined ? null : <RunStatusPill status={last.status} />}
        </span>
        {routine.nextRunAt === undefined ? null : (
          <span>{`Next ${untilOf(routine.nextRunAt, board.now)}`}</span>
        )}
      </span>
      <RoutineControls routine={routine} />
    </li>
  );
};

/** Routine rows; `compact` drops the Agent and Project chips (an Agent's own settings). */
export const RoutineList = ({
  compact = false,
  onNew,
  routines,
  ...names
}: Names & {
  readonly compact?: boolean;
  /** Opens the New Routine form from the empty state; absent shows none. */
  readonly onNew?: () => void;
  readonly routines: readonly RoutineEntry[];
}) =>
  routines.length === 0 ? (
    <div className="flex flex-col items-center gap-y-3 py-6 text-center">
      <p className={META}>
        No Routines yet. A Routine runs an Agent on a schedule.
      </p>
      {onNew === undefined ? null : (
        <ActionButton onClick={onNew}>New Routine</ActionButton>
      )}
    </div>
  ) : (
    <ul className="flex flex-col">
      {routines.map((routine) => (
        <RoutineItem
          {...names}
          compact={compact}
          key={routine.id}
          routine={routine}
        />
      ))}
    </ul>
  );

/** The run history: Routine, status, the outcome summary, when it started, how long it took. */
export const RunHistory = ({
  board: given,
  routineIds,
}: {
  /** The board to read; the provider's when absent. */
  readonly board?: RoutineBoard;
  readonly routineIds?: readonly string[];
}) => {
  const shared = useRoutineBoard().board;
  const board = given ?? shared;
  const runs = board.runs.filter(
    (run) => routineIds === undefined || routineIds.includes(run.routineId),
  );
  if (runs.length === 0)
    return <p className={cn(META, "py-6 text-center")}>No runs yet.</p>;
  return (
    <ul aria-label="Run history" className="flex flex-col">
      {runs.map((run) => (
        <li
          className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--shell-rail-row-radius)] px-[var(--shell-thread-row-pad-x)] py-2 hover:bg-[oklch(var(--shell-row-hover))]"
          key={run.id}
        >
          <RunStatusPill status={run.status} />
          <span className="flex min-w-0 flex-1 basis-56 flex-col">
            <RunName
              name={
                board.routines.find(({ id }) => id === run.routineId)?.name ??
                run.routineId
              }
            />
            <span className={cn(META, "truncate")} title={run.summary}>
              {run.summary}
            </span>
          </span>
          <span className={cn(META, "flex shrink-0 gap-x-3 tabular-nums")}>
            <span className="capitalize">{run.trigger}</span>
            <span>{`${ageOf(run.startedAt, board.now)} ago`}</span>
            <span className="w-14 text-right">
              {run.durationSeconds === undefined
                ? "—"
                : durationOf(run.durationSeconds)}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
};
