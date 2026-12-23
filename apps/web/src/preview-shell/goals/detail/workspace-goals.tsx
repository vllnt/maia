"use client";

import {
  type ReactNode,
  type RefObject,
  useMemo,
  useRef,
  useState,
} from "react";

import { type GoalLinks, previewGoalLinksOf } from "../items";
import { useGoalProjects } from "../items";
import { GoalFilters, QuickAdd, Refusal, useGoalKeyboard } from "../items";
import {
  assignedToMeOf,
  columnsIn,
  columnsOf,
  filterGoals,
  goalFilterOf,
  labelOptionsOf,
  taskOrderOf,
  triageQueueOf,
} from "../model";
import {
  GOAL_LAYOUTS,
  type GoalColumnId,
  type GoalFilter,
  type GoalLayout,
} from "../model";

import { GoalsBody, GoalsHeader } from "./lanes";
import {
  FiledNotice,
  useTaskAdd,
  useTaskChanges,
  useTaskWalk,
} from "./task-actions";

export type WorkspaceGoalsProps = {
  /** Focus the "New task" line on arrival. */
  readonly creating?: boolean;
  /** The shell's buttons for the start of the header (the rail drawer's opener below `md`). */
  readonly headerStart?: ReactNode;
  readonly initialLayout?: GoalLayout;
  /** The scope to open on: a Project id (from `?project=`); any scope when absent. */
  readonly initialProject?: string;
  /** The lanes the List and the Board show, in order; the six when absent. */
  readonly lanes?: readonly GoalColumnId[];
  /** The Workspace's Projects, for the scope filter. */
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  /** The Workspace whose `/preview` routes each goal links to, and whose People, Agents and Teams own its goals. */
  readonly workspaceId: string;
};

/** The view after `layout`: List, Board, Triage, then List again. */
const nextLayoutOf = (layout: GoalLayout): GoalLayout =>
  GOAL_LAYOUTS[(GOAL_LAYOUTS.indexOf(layout) + 1) % GOAL_LAYOUTS.length] ??
  "list";

/** The Workspace goals page's state: layout, filters, keys and quick add. */
const useWorkspaceGoals = (
  workspaceId: string,
  initialLayout: GoalLayout,
  {
    initialProject,
    lanes,
  }: Pick<WorkspaceGoalsProps, "initialProject" | "lanes">,
) => {
  const changes = useTaskChanges(workspaceId);
  const { context, onTask, problem, roster, state } = changes;
  const [layout, setLayout] = useState<GoalLayout>(initialLayout);
  const [filter, setFilter] = useState<GoalFilter>(() =>
    goalFilterOf(initialProject),
  );
  const columns = useMemo(() => {
    const all = columnsOf(state.goals, filter, state.sessions);
    return lanes === undefined ? all : columnsIn(all, lanes);
  }, [state.goals, filter, state.sessions, lanes]);
  const triage = useMemo(
    () => triageQueueOf(state.goals, filter, state.sessions),
    [state.goals, filter, state.sessions],
  );
  const listRef = useRef<HTMLDivElement>(null);
  const { onMove, selected } = useTaskWalk(
    listRef,
    taskOrderOf(layout, columns, triage),
  );
  const { addRef, filtersRef } = useGoalKeyboard({
    listRef,
    onMove,
    onTask,
    onView: () => {
      setLayout(nextLayoutOf);
    },
  });
  const total = columns.reduce((sum, column) => sum + column.goals.length, 0);
  const needsYouCount = filterGoals(
    state.goals,
    { ...filter, needsYou: true },
    state.sessions,
  ).length;
  const adding = useTaskAdd(changes, filter);
  return {
    adding: { ...adding, problem },
    addRef,
    columns,
    context,
    filter,
    filtersRef,
    layout,
    listRef,
    mineIds: assignedToMeOf(roster.principals, roster.viewerId),
    needsYouCount,
    selected,
    setFilter,
    setLayout,
    state,
    total,
    triage,
  };
};

/** The create line, with a refusal or a filed task's failed assignment under it. */
const CreateLine = ({
  adding,
  creating,
  inputRef,
  links,
}: {
  readonly adding: ReturnType<typeof useWorkspaceGoals>["adding"];
  readonly creating: boolean;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly links: GoalLinks;
}) => (
  <>
    <QuickAdd
      focusOnMount={creating}
      inputRef={inputRef}
      onAdd={adding.handleAdd}
    />
    <Refusal text={adding.problem} />
    {Object.values(adding.filed).map((filed) => (
      <FiledNotice
        filed={filed}
        key={filed.goalId}
        links={links}
        onRetry={adding.handleRetry}
      />
    ))}
  </>
);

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
  lanes,
  projects: given,
  workspaceId,
}: WorkspaceGoalsProps) => {
  const projects = useGoalProjects(workspaceId, given);
  const { addRef, filtersRef, listRef, setFilter, setLayout, ...page } =
    useWorkspaceGoals(workspaceId, initialLayout, { initialProject, lanes });
  const links = previewGoalLinksOf(workspaceId);
  return (
    <div className="flex h-full min-h-0 flex-col bg-[oklch(var(--shell-canvas))]">
      <GoalsHeader
        headerStart={headerStart}
        layout={page.layout}
        onLayout={setLayout}
        total={page.total}
      />
      <div className="flex shrink-0 flex-col gap-y-3 px-3 pt-3 md:px-[var(--shell-thread-pad-x)]">
        <GoalFilters
          filter={page.filter}
          filtersRef={filtersRef}
          labels={labelOptionsOf(page.state.goals)}
          mineIds={page.mineIds}
          needsYouCount={page.needsYouCount}
          onChange={setFilter}
          principals={page.context.principals}
          projects={projects}
        />
        <CreateLine
          adding={page.adding}
          creating={creating}
          inputRef={addRef}
          links={links}
        />
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-6 md:px-[var(--shell-thread-pad-x)]"
        ref={listRef}
      >
        <GoalsBody
          columns={page.columns}
          context={page.context}
          layout={page.layout}
          links={links}
          scroller={listRef}
          {...(page.selected === undefined ? {} : { selected: page.selected })}
          total={page.total}
          triage={page.triage}
        />
      </div>
    </div>
  );
};
