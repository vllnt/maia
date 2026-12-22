"use client";

import { createContext, type ReactNode, use } from "react";

import { cn } from "@vllnt/ui";

import type { AgentRow } from "../..";
import { AgentFace, ageOf } from "../../goals";
import type { RoutineBoard, RoutineEntry } from "../model";
import {
  misplacedProjectOf,
  routineAlarmOf,
  scheduleWordsOf,
  untilOf,
} from "../model";

import { AlarmPill, META, RoutineControls, RunHistory } from "./list";
import { useRoutineBoard } from "./store";

/** One Routine as the Node shows it (`routine.show`): the Routine and its newest runs, or why it could not read them. */
export type RoutineRead =
  | { readonly board: RoutineBoard; readonly status: "ready" }
  | { readonly status: "failed"; readonly text: string }
  | { readonly status: "loading" };

/** Reads one Routine; the live shell passes the one that asks the Node. */
type RoutineReader = (routineId: string) => RoutineRead;

const ReaderContext = createContext<RoutineReader | undefined>(undefined);

const NO_NODE: RoutineRead = {
  status: "failed",
  text: "This page is not connected to a Node, so it cannot read the Routine.",
};
const useNoReader: RoutineReader = () => NO_NODE;

/** Gives the Routine page its read of the Node. */
export const RoutineReaderProvider = ({
  children,
  reader,
}: {
  readonly children: ReactNode;
  readonly reader?: RoutineReader;
}) => <ReaderContext value={reader}>{children}</ReaderContext>;

/** The newer of the page's read and the shared list (which holds the Node's answer to a change made here). */
const newerOf = (
  shown: RoutineEntry,
  listed: RoutineEntry | undefined,
): RoutineEntry =>
  listed !== undefined &&
  Number(listed.revision ?? 0) > Number(shown.revision ?? 0)
    ? listed
    : shown;

const Line = ({
  children,
  label,
}: {
  readonly children: ReactNode;
  readonly label: string;
}) => (
  <div className="flex gap-x-3">
    <dt className={cn(META, "w-24 shrink-0")}>{label}</dt>
    <dd className="min-w-0 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))] [overflow-wrap:anywhere]">
      {children}
    </dd>
  </div>
);

/** The schedule in words, the Agent, the Project, and the next and last run. */
const Facts = ({
  agents,
  board,
  projects,
  routine,
}: {
  readonly agents: readonly AgentRow[];
  readonly board: RoutineBoard;
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  readonly routine: RoutineEntry;
}) => {
  const agent = agents.find(({ id }) => id === routine.agentId);
  const project = projects.find(({ id }) => id === routine.projectId);
  const last = board.runs[0];
  return (
    <dl className="flex flex-col gap-y-2">
      <Line label="Schedule">{scheduleWordsOf(routine.schedule)}</Line>
      <Line label="Agent">
        {agent === undefined ? (
          (routine.agentId ?? "None")
        ) : (
          <span className="inline-flex items-center gap-x-1.5">
            <AgentFace agent={agent} />
            {agent.name}
          </span>
        )}
      </Line>
      <Line label="Project">
        {project?.name ?? routine.projectId ?? "None"}
      </Line>
      <Line label="Next run">
        {routine.nextRunAt === undefined
          ? "None scheduled"
          : untilOf(routine.nextRunAt, board.now)}
      </Line>
      <Line label="Last run">
        {last === undefined
          ? "Never ran"
          : `${ageOf(last.startedAt, board.now)} ago`}
      </Line>
    </dl>
  );
};

type RoutineDetailProps = {
  readonly agents: readonly AgentRow[];
  /** What shows when the Node holds no Routine of this id: the frame's not-found page. */
  readonly missing: ReactNode;
  /** The Project the address names; absent at the Workspace's level. */
  readonly projectId?: string;
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  /** The receipt of the create that opened this page, in words. */
  readonly receipt?: string;
  /** What shows when the Routine belongs to another Project than the address's: a move to its own address. */
  readonly renderElsewhere?: (projectId: string) => ReactNode;
  readonly routineId: string;
};

const STATE_WORDS: Readonly<Record<RoutineEntry["state"], string>> = {
  active: "Active",
  disabled: "Disabled for good",
  paused: "Paused",
};

/**
 * One Routine's page, read from the Node (`routine.show`): its state and
 * schedule in words, its Agent and Project, the next and last run, a flag
 * when its runs keep failing or it fires too often, its controls, and its
 * run history.
 */
export const RoutineDetail = ({
  agents,
  missing,
  projectId,
  projects,
  receipt,
  renderElsewhere,
  routineId,
}: RoutineDetailProps) => {
  const useReader = use(ReaderContext) ?? useNoReader;
  const read = useReader(routineId);
  const { board: shared } = useRoutineBoard();
  if (read.status === "loading")
    return <p className={cn(META, "p-6")}>Reading the Routine…</p>;
  if (read.status === "failed")
    return (
      <p className={cn(META, "p-6")} role="alert">
        {read.text}
      </p>
    );
  const [first] = read.board.routines;
  if (first === undefined) return missing;
  const home = misplacedProjectOf(first, projectId);
  if (home !== undefined && renderElsewhere !== undefined)
    return renderElsewhere(home);
  const routine = newerOf(
    first,
    shared.routines.find(({ id }) => id === routineId),
  );
  const alarm = routineAlarmOf(read.board.runs, routine.id, read.board.now);
  return (
    <section
      aria-label={routine.name}
      className="flex h-full min-h-0 flex-col overflow-y-auto bg-[oklch(var(--shell-canvas))] px-3 py-5 md:px-[var(--shell-thread-pad-x)]"
    >
      <div className="flex max-w-3xl flex-col gap-y-5">
        <header className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 truncate text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]">
            {routine.name}
          </h1>
          <span className={META}>{STATE_WORDS[routine.state]}</span>
          {alarm === undefined ? null : <AlarmPill text={alarm} />}
        </header>
        {receipt === undefined ? null : (
          <p className={META} role="status">
            {receipt}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <RoutineControls routine={routine} />
        </div>
        <Facts
          agents={agents}
          board={read.board}
          projects={projects}
          routine={routine}
        />
        <div className="flex flex-col gap-y-2">
          <h2 className={META}>Run history</h2>
          <RunHistory board={read.board} routineIds={[routine.id]} />
        </div>
      </div>
    </section>
  );
};
