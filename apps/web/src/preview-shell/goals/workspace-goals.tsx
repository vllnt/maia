"use client";

import { type ReactNode, useMemo, useRef, useState } from "react";

import { cn } from "@vllnt/ui";

import {
  assignedToMeOf,
  columnsOf,
  filterGoals,
  goalFilterOf,
  labelOptionsOf,
} from "./board";
import { CAPS, GoalCard, type GoalItemContext, GoalRow, META } from "./items";
import { type GoalLinks, previewGoalLinksOf } from "./links";
import {
  type GoalColumn,
  type GoalFilter,
  type GoalLayout,
  WORKSPACE_SCOPE,
} from "./model";
import { addGoalTo, useGoalItems, useGoalProjects } from "./store";
import {
  GoalFilters,
  LayoutToggle,
  QuickAdd,
  useGoalKeyboard,
} from "./toolbar";

export type WorkspaceGoalsProps = {
  /** Focus the "New goal" line on arrival. */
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

/** A heading's name with its count apart: "Goals, 7", not "Goals7". */
const countedOf = (label: string, count: number) =>
  `${label}, ${String(count)}`;

type ViewProps = {
  readonly columns: readonly GoalColumn[];
  readonly context: GoalItemContext;
  readonly links: GoalLinks;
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
 * The board: Backlog, In progress, Done and Failed side by side when the
 * centre fits all four, two by two when it fits two, stacked below that.
 */
const GoalBoard = ({ columns, context, links }: ViewProps) => (
  <div className="[container-type:inline-size]">
    <div className="grid grid-cols-1 gap-x-3 gap-y-6 pt-[var(--shell-thread-group-gap)] [@container(min-width:28rem)]:grid-cols-2 [@container(min-width:56rem)]:grid-cols-4">
      {columns.map((column) => (
        <section className="flex min-w-0 flex-col" key={column.id}>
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
  </div>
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
      aria-label={countedOf("Goals", total)}
      className="flex-1 text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] leading-[var(--shell-lh-body)] text-[oklch(var(--shell-text-primary))]"
      id="goals-title"
    >
      Goals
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
  if (total === 0)
    return (
      <p className={cn(META, "py-10 text-center")}>
        No goal matches these filters. Add one above, or clear a filter.
      </p>
    );
  return layout === "list" ? <GoalList {...view} /> : <GoalBoard {...view} />;
};

/** The Workspace goals page's state: layout, filters, keys and quick add. */
const useWorkspaceGoals = (
  workspaceId: string,
  initialLayout: GoalLayout,
  initialProject: string | undefined,
) => {
  const { change, context, roster, state } = useGoalItems(workspaceId);
  const [layout, setLayout] = useState<GoalLayout>(initialLayout);
  const [filter, setFilter] = useState<GoalFilter>(() =>
    goalFilterOf(initialProject),
  );
  const listRef = useRef<HTMLDivElement>(null);
  const addRef = useGoalKeyboard(listRef, (goalId) => {
    change({ actor: roster.viewerId, goalId, kind: "start" });
  });
  const columns = useMemo(
    () => columnsOf(state.goals, filter, state.sessions),
    [state.goals, filter, state.sessions],
  );
  const total = columns.reduce((sum, column) => sum + column.goals.length, 0);
  const needsYouCount = filterGoals(
    state.goals,
    { ...filter, needsYou: true },
    state.sessions,
  ).length;
  const handleAdd = addGoalTo(
    { change, state },
    {
      actorId: roster.viewerId,
      assigneeId: filter.assigneeId,
      projectId:
        filter.project === WORKSPACE_SCOPE ? undefined : filter.project,
    },
  );
  return {
    addRef,
    columns,
    context,
    filter,
    handleAdd,
    layout,
    listRef,
    mineIds: assignedToMeOf(roster.principals, roster.viewerId),
    needsYouCount,
    setFilter,
    setLayout,
    state,
    total,
  };
};

/**
 * The organisation's goals as a task manager: a list or a board (Backlog,
 * In progress, Done, Failed), filters, a quick-add line, J/K/Enter/N keys
 * and per-goal actions. Each goal opens its detail through `links.goal`.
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
    handleAdd,
    layout,
    listRef,
    mineIds,
    needsYouCount,
    setFilter,
    setLayout,
    state,
    total,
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
          labels={labelOptionsOf(state.goals)}
          mineIds={mineIds}
          needsYouCount={needsYouCount}
          onChange={setFilter}
          principals={context.principals}
          projects={projects}
        />
        <QuickAdd
          focusOnMount={creating}
          inputRef={addRef}
          onAdd={handleAdd}
          placeholder="New goal"
        />
      </div>
      <div
        className="min-h-0 flex-1 overflow-auto px-3 pb-6 md:px-[var(--shell-thread-pad-x)]"
        ref={listRef}
      >
        <GoalsBody
          columns={columns}
          context={context}
          layout={layout}
          links={links}
          total={total}
        />
      </div>
    </div>
  );
};
