"use client";

import { type ReactNode, useMemo, useRef, useState } from "react";

import { cn } from "@vllnt/ui";

import type { WriteOutcome } from "../frame";

import {
  acceptOf,
  assignedToMeOf,
  columnsOf,
  declineOf,
  filterGoals,
  goalFilterOf,
  labelOptionsOf,
  triageQueueOf,
} from "./board";
import type { GoalChange } from "./changes";
import {
  CAPS,
  GoalActions,
  GoalCard,
  type GoalItemContext,
  GoalRow,
  GoalRowLink,
  META,
  NOT_OFFERED_HERE,
} from "./items";
import { type GoalLinks, previewGoalLinksOf } from "./links";
import {
  type Goal,
  GOAL_LAYOUTS,
  type GoalColumn,
  type GoalFilter,
  type GoalLayout,
  WORKSPACE_SCOPE,
} from "./model";
import {
  addGoalTo,
  type GoalDraft,
  useGoalItems,
  useGoalProjects,
} from "./store";
import {
  GoalFilters,
  type GoalKeyAct,
  LayoutToggle,
  QuickAdd,
  Refusal,
  useGoalKeyboard,
} from "./toolbar";

export type WorkspaceGoalsProps = {
  /** Focus the "New task" line on arrival. */
  readonly creating?: boolean;
  /** The shell's buttons for the start of the header (the rail drawer's opener below `md`). */
  readonly headerStart?: ReactNode;
  readonly initialLayout?: GoalLayout;
  /** The scope to open on: a Project id (from `?project=`); any scope when absent. */
  readonly initialProject?: string;
  /** The Workspace's Projects, for the scope filter. */
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  /** The Workspace whose `/preview` routes each goal links to, and whose People, Agents and Teams own its goals. */
  readonly workspaceId: string;
};

const HEAD = "flex h-[var(--shell-thread-group-head-h)] items-center";

/** A heading's count, shown; the heading's label reads it (`countedOf`). */
const Count = ({ value }: { readonly value: number }) => (
  <span
    aria-hidden="true"
    className="ml-2 tabular-nums text-[oklch(var(--shell-text-muted))]"
  >
    {value}
  </span>
);

/** A heading's name with its count apart: "Tasks, 7", not "Tasks7". */
const countedOf = (label: string, count: number) =>
  `${label}, ${String(count)}`;

type ViewProps = {
  readonly columns: readonly GoalColumn[];
  readonly context: GoalItemContext;
  readonly links: GoalLinks;
  readonly triage: readonly Goal[];
};

/** The list: one caps section per non-empty column, 54 px rows. */
const GoalList = ({ columns, context, links }: ViewProps) =>
  columns
    .filter((column) => column.goals.length > 0)
    .map((column) => (
      <section className="pt-[var(--shell-thread-group-gap)]" key={column.id}>
        <h2
          aria-label={countedOf(column.label, column.goals.length)}
          className={cn(CAPS, HEAD)}
        >
          {column.label}
          <Count value={column.goals.length} />
        </h2>
        <ul className="flex flex-col">
          {column.goals.map((goal) => (
            <GoalRow
              context={context}
              goal={goal}
              href={links.goal(goal.id)}
              key={goal.id}
            />
          ))}
        </ul>
      </section>
    ));

/**
 * The board: the six lanes side by side, sharing the width when it fits
 * them; on a narrower centre the lanes scroll sideways, one snap per lane.
 */
const GoalBoard = ({ columns, context, links }: ViewProps) => (
  <div
    aria-label="Task board"
    className="flex snap-x snap-mandatory gap-x-3 overflow-x-auto overscroll-x-contain pt-[var(--shell-thread-group-gap)]"
    role="region"
  >
    {columns.map((column) => (
      <section
        className="flex w-[min(16rem,85%)] min-w-[min(13rem,85%)] flex-1 shrink-0 snap-start flex-col"
        key={column.id}
      >
        <h2
          aria-label={countedOf(column.label, column.goals.length)}
          className={cn(CAPS, HEAD)}
        >
          {column.label}
          <Count value={column.goals.length} />
        </h2>
        <ul className="flex flex-col gap-y-2">
          {column.goals.map((goal) => (
            <GoalCard
              context={context}
              goal={goal}
              href={links.goal(goal.id)}
              key={goal.id}
            />
          ))}
          {column.goals.length === 0 ? (
            <li
              className={cn(
                META,
                "rounded-[var(--shell-rail-row-radius)] border border-dashed border-[oklch(var(--shell-divider))] p-3 text-[oklch(var(--shell-text-muted))]",
              )}
            >
              Nothing here
            </li>
          ) : null}
        </ul>
      </section>
    ))}
  </div>
);

/**
 * The Triage view: one column of the tasks that wait on a person (triage,
 * held, failed), each with its Accept (`Y`) and Decline (`X`) at hand.
 */
const TriageQueue = ({ context, links, triage }: ViewProps) => (
  <section className="mx-auto w-full max-w-3xl pt-[var(--shell-thread-group-gap)]">
    <h2
      aria-label={countedOf("Needs a decision", triage.length)}
      className={cn(CAPS, HEAD)}
    >
      Needs a decision
      <Count value={triage.length} />
    </h2>
    <ul className="flex flex-col gap-y-2">
      {triage.map((goal) => (
        <li
          className="flex flex-col gap-2 rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-divider))] p-2 sm:flex-row sm:items-center"
          key={goal.id}
        >
          <GoalRowLink
            className="sm:w-auto sm:flex-1 sm:shrink"
            context={context}
            goal={goal}
            href={links.goal(goal.id)}
          />
          <GoalActions
            canUpdate={context.canUpdate}
            goal={goal}
            onAction={(id, kind) => {
              context.onAction(id, kind);
            }}
            size="md"
          />
        </li>
      ))}
    </ul>
    {triage.length === 0 ? (
      <p className={cn(META, "py-10 text-center")}>
        Nothing waits on a decision. New tasks land here first.
      </p>
    ) : null}
  </section>
);

const GoalsHeader = ({
  headerStart,
  layout,
  onLayout,
  total,
}: {
  readonly headerStart?: ReactNode;
  readonly layout: GoalLayout;
  readonly onLayout: (layout: GoalLayout) => void;
  readonly total: number;
}) => (
  <header className="flex h-[var(--shell-header-h)] shrink-0 items-center gap-x-2 border-b border-[oklch(var(--shell-divider))] px-3 md:px-[var(--shell-thread-pad-x)]">
    {headerStart}
    <h1
      aria-label={countedOf("Tasks", total)}
      className="min-w-0 flex-1 truncate text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] leading-[var(--shell-lh-body)] text-[oklch(var(--shell-text-primary))]"
      id="goals-title"
    >
      Tasks
      <Count value={total} />
    </h1>
    <LayoutToggle layout={layout} onChange={onLayout} />
  </header>
);

const GoalsBody = ({
  layout,
  total,
  ...view
}: ViewProps & { readonly layout: GoalLayout; readonly total: number }) => {
  if (layout === "triage") return <TriageQueue {...view} />;
  if (total === 0)
    return (
      <p className={cn(META, "py-10 text-center")}>
        No task matches these filters. Add one above, or clear a filter.
      </p>
    );
  return layout === "list" ? <GoalList {...view} /> : <GoalBoard {...view} />;
};

/** The view after `layout`: List, Board, Triage, then List again. */
const nextLayoutOf = (layout: GoalLayout): GoalLayout =>
  GOAL_LAYOUTS[(GOAL_LAYOUTS.indexOf(layout) + 1) % GOAL_LAYOUTS.length] ??
  "list";

/** `Y` or `X` on a task as a change, when its state allows one. */
const taskActionOf = (
  act: "accept" | "decline",
  goal: Goal,
  actor: string,
): GoalChange | undefined => {
  const kind = act === "accept" ? acceptOf(goal) : declineOf(goal);
  return kind === undefined ? undefined : { actor, goalId: goal.id, kind };
};

/**
 * The page's changes: each goes to the board as the viewer, and a refusal
 * shows under the create line until the next change; where the host cannot
 * send `board.task.update`, a priority or Accept stops here with the reason.
 */
const useTaskChanges = (workspaceId: string) => {
  const items = useGoalItems(workspaceId);
  const { change, roster, state } = items;
  const [problem, setProblem] = useState<string>();
  const report = (outcome: WriteOutcome) => {
    setProblem(outcome.status === "failed" ? outcome.text : undefined);
  };
  const actor = roster.viewerId;
  const run = (next: GoalChange) => {
    if (
      !items.context.canUpdate &&
      (next.kind === "update" || next.kind === "accept")
    )
      setProblem(NOT_OFFERED_HERE);
    else change(next, report);
  };
  const context: GoalItemContext = {
    ...items.context,
    onAction: (goalId, kind) => {
      run({ actor, goalId, kind });
    },
  };
  const onTask = (goalId: string, act: GoalKeyAct) => {
    const goal = state.goals.find(({ id }) => id === goalId);
    if (goal === undefined) return;
    const next: GoalChange | undefined =
      typeof act === "object"
        ? { actor, goalId, kind: "update", priority: act.priority }
        : taskActionOf(act, goal, actor);
    if (next !== undefined) run(next);
  };
  return { change, context, onTask, problem, report, roster, state };
};

/** The Workspace goals page's state: layout, filters, keys and quick add. */
const useWorkspaceGoals = (
  workspaceId: string,
  initialLayout: GoalLayout,
  initialProject: string | undefined,
) => {
  const { change, context, onTask, problem, report, roster, state } =
    useTaskChanges(workspaceId);
  const [layout, setLayout] = useState<GoalLayout>(initialLayout);
  const [filter, setFilter] = useState<GoalFilter>(() =>
    goalFilterOf(initialProject),
  );
  const listRef = useRef<HTMLDivElement>(null);
  const { addRef, filtersRef } = useGoalKeyboard({
    listRef,
    onTask,
    onView: () => {
      setLayout(nextLayoutOf);
    },
  });
  const columns = useMemo(
    () => columnsOf(state.goals, filter, state.sessions),
    [state.goals, filter, state.sessions],
  );
  const triage = useMemo(
    () => triageQueueOf(state.goals, filter, state.sessions),
    [state.goals, filter, state.sessions],
  );
  const total = columns.reduce((sum, column) => sum + column.goals.length, 0);
  const needsYouCount = filterGoals(
    state.goals,
    { ...filter, needsYou: true },
    state.sessions,
  ).length;
  const add = addGoalTo(
    { change, state },
    {
      actorId: roster.viewerId,
      assigneeId: filter.assigneeId,
      projectId:
        filter.project === WORKSPACE_SCOPE ? undefined : filter.project,
    },
  );
  const handleAdd = (
    draft: GoalDraft,
    onOutcome: (outcome: WriteOutcome) => void,
  ) => {
    add(draft, (outcome) => {
      report(outcome);
      onOutcome(outcome);
    });
  };
  return {
    addRef,
    columns,
    context,
    filter,
    filtersRef,
    handleAdd,
    layout,
    listRef,
    mineIds: assignedToMeOf(roster.principals, roster.viewerId),
    needsYouCount,
    problem,
    setFilter,
    setLayout,
    state,
    total,
    triage,
  };
};

/**
 * The Workspace's tasks: a List grouped by lane, a Board of six lanes or a
 * Triage queue (`V` cycles them), filters and search, the create line
 * (`C`) and the task keys of `useGoalKeyboard`. Each task opens its detail
 * through `links.goal`.
 */
export const WorkspaceGoals = ({
  creating = false,
  headerStart,
  initialLayout = "list",
  initialProject,
  projects: given,
  workspaceId,
}: WorkspaceGoalsProps) => {
  const projects = useGoalProjects(workspaceId, given);
  const {
    addRef,
    columns,
    context,
    filter,
    filtersRef,
    handleAdd,
    layout,
    listRef,
    mineIds,
    needsYouCount,
    problem,
    setFilter,
    setLayout,
    state,
    total,
    triage,
  } = useWorkspaceGoals(workspaceId, initialLayout, initialProject);
  const links = previewGoalLinksOf(workspaceId);
  return (
    <div className="flex h-full min-h-0 flex-col bg-[oklch(var(--shell-canvas))]">
      <GoalsHeader
        headerStart={headerStart}
        layout={layout}
        onLayout={setLayout}
        total={total}
      />
      <div className="flex shrink-0 flex-col gap-y-3 px-3 pt-3 md:px-[var(--shell-thread-pad-x)]">
        <GoalFilters
          filter={filter}
          filtersRef={filtersRef}
          labels={labelOptionsOf(state.goals)}
          mineIds={mineIds}
          needsYouCount={needsYouCount}
          onChange={setFilter}
          principals={context.principals}
          projects={projects}
        />
        <QuickAdd focusOnMount={creating} inputRef={addRef} onAdd={handleAdd} />
        <Refusal text={problem} />
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-6 md:px-[var(--shell-thread-pad-x)]"
        ref={listRef}
      >
        <GoalsBody
          columns={columns}
          context={context}
          layout={layout}
          links={links}
          total={total}
          triage={triage}
        />
      </div>
    </div>
  );
};
