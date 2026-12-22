"use client";

import {
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { cn } from "@vllnt/ui";

import { FOCUS, TOUCH_TARGET } from "../../../rows";
import { WindowedList } from "../../../windowed-list";
import { ShellLink as Link } from "../../navigation";
import { TONE_TEXT } from "../../settings";
import {
  CAPS,
  GoalActions,
  GoalCard,
  type GoalItemContext,
  GoalRow,
  GoalRowLink,
  META,
  NOT_OFFERED_HERE,
} from "../items";
import { type GoalLinks, previewGoalLinksOf } from "../items";
import {
  addGoalTo,
  type Filed,
  type FiledTasks,
  filedWith,
  type GoalDraft,
  type GoalOutcome,
  retriedWith,
  settledWith,
  useGoalItems,
  useGoalProjects,
} from "../items";
import {
  GoalFilters,
  type GoalKeyAct,
  LayoutToggle,
  QuickAdd,
  Refusal,
  useGoalKeyboard,
} from "../items";
import type { GoalChange } from "../model";
import {
  acceptOf,
  assignedToMeOf,
  columnsIn,
  columnsOf,
  declineOf,
  filterGoals,
  goalFilterOf,
  labelOptionsOf,
  taskOrderOf,
  triageQueueOf,
} from "../model";
import { movedFocusOf } from "../model";
import {
  type Goal,
  GOAL_LAYOUTS,
  type GoalColumn,
  type GoalColumnId,
  type GoalFilter,
  type GoalLayout,
  WORKSPACE_SCOPE,
} from "../model";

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

/** A lane's caps heading with its count. */
const LaneHeading = ({
  count,
  label,
}: {
  readonly count: number;
  readonly label: string;
}) => (
  <h2 aria-label={countedOf(label, count)} className={cn(CAPS, HEAD)}>
    {label}
    <Count value={count} />
  </h2>
);

type ViewProps = {
  readonly columns: readonly GoalColumn[];
  readonly context: GoalItemContext;
  readonly links: GoalLinks;
  /** The element that scrolls the views up and down. */
  readonly scroller: RefObject<HTMLElement | null>;
  /** The task J or K moved to, kept in the DOM wherever its lane scrolls. */
  readonly selected?: string;
  readonly triage: readonly Goal[];
};

/**
 * A row's height before it renders, in px, which each lane measures once
 * the row shows: a list row (`--shell-thread-row-h`), a Board card and a
 * Triage row, each with the gap under it.
 */
const ESTIMATE = { card: 120, row: 54, triage: 72 } as const;

/** One lane's tasks: the rows near the viewport render (`WindowedList`). */
const Lane = ({
  estimate,
  goals,
  renderItem,
  scroller,
  selected,
}: Pick<ViewProps, "scroller" | "selected"> & {
  readonly estimate: number;
  readonly goals: readonly Goal[];
  readonly renderItem: (goal: Goal) => ReactNode;
}) => (
  <WindowedList
    as="ul"
    estimate={estimate}
    items={goals}
    {...(selected === undefined ? {} : { keep: selected })}
    keyOf={({ id }) => id}
    renderItem={renderItem}
    scroller={scroller}
  />
);

/** The list: one caps section per non-empty column, 54 px rows. */
const GoalList = ({ columns, context, links, ...lane }: ViewProps) =>
  columns
    .filter((column) => column.goals.length > 0)
    .map((column) => (
      <section className="pt-[var(--shell-thread-group-gap)]" key={column.id}>
        <LaneHeading count={column.goals.length} label={column.label} />
        <Lane
          {...lane}
          estimate={ESTIMATE.row}
          goals={column.goals}
          renderItem={(goal) => (
            <GoalRow context={context} goal={goal} href={links.goal(goal.id)} />
          )}
        />
      </section>
    ));

/**
 * The board: the six lanes side by side, sharing the width when it fits
 * them; on a narrower centre the lanes scroll sideways, one snap per lane.
 */
const GoalBoard = ({ columns, context, links, ...lane }: ViewProps) => (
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
        <LaneHeading count={column.goals.length} label={column.label} />
        {column.goals.length === 0 ? (
          <p
            className={cn(
              META,
              "rounded-[var(--shell-rail-row-radius)] border border-dashed border-[oklch(var(--shell-divider))] p-3 text-[oklch(var(--shell-text-muted))]",
            )}
          >
            Nothing here
          </p>
        ) : (
          <Lane
            {...lane}
            estimate={ESTIMATE.card}
            goals={column.goals}
            renderItem={(goal) => (
              <div className="pb-2">
                <GoalCard
                  context={context}
                  goal={goal}
                  href={links.goal(goal.id)}
                />
              </div>
            )}
          />
        )}
      </section>
    ))}
  </div>
);

/**
 * The Triage view: one column of the tasks that wait on a person (triage,
 * held, failed), each with its Accept (`Y`) and Decline (`X`) at hand.
 */
const TriageQueue = ({ context, links, triage, ...lane }: ViewProps) => (
  <section className="mx-auto w-full max-w-3xl pt-[var(--shell-thread-group-gap)]">
    <LaneHeading count={triage.length} label="Needs a decision" />
    <Lane
      {...lane}
      estimate={ESTIMATE.triage}
      goals={triage}
      renderItem={(goal) => (
        <div className="pb-2">
          <div className="flex flex-col gap-2 rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-divider))] p-2 sm:flex-row sm:items-center">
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
          </div>
        </div>
      )}
    />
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
  const report = (outcome: GoalOutcome) => {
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

/**
 * Each filed task whose assignment failed, and its Retry: the same
 * assignment under its command id and inputs while the Node has not
 * answered it, else the assignment again at the task's current revision.
 * An answer settles its task's entry while its Retry still owns it.
 */
const useFiled = (
  change: (
    next: GoalChange,
    onOutcome?: (outcome: GoalOutcome) => void,
  ) => void,
  actor: string,
) => {
  const [filed, setFiled] = useState<FiledTasks>({});
  const attempts = useRef(0);
  const retry = (goalId: string) => {
    const entry = filed[goalId];
    if (entry === undefined || entry.attempt !== undefined) return;
    attempts.current += 1;
    const owner = { attempt: attempts.current, goalId };
    setFiled((tasks) => retriedWith(tasks, owner));
    const settle = (outcome: GoalOutcome) => {
      setFiled((tasks) => settledWith(tasks, owner, outcome));
    };
    if (entry.again === undefined)
      change(
        {
          actor,
          filed: true,
          goalId,
          kind: "assign",
          ...(entry.assigneeId === undefined
            ? {}
            : { assigneeId: entry.assigneeId }),
        },
        settle,
      );
    else entry.again(settle);
  };
  return {
    filed,
    retry,
    setFiled: (next: Filed) => {
      setFiled((tasks) => filedWith(tasks, next));
    },
  };
};

/**
 * Says the Node filed a new task but its assignment failed: the task's
 * link, whose detail changes the assignee, the reason, and Retry, which
 * waits while a Retry of it does.
 */
const FiledNotice = ({
  filed,
  links,
  onRetry,
}: {
  readonly filed: Filed;
  readonly links: GoalLinks;
  readonly onRetry: (goalId: string) => void;
}) => (
  <div
    className={cn(
      META,
      TONE_TEXT.broken,
      "flex flex-wrap items-center gap-x-2",
    )}
    role="alert"
  >
    <span>
      Filed{" "}
      <Link
        className={cn("underline underline-offset-2", FOCUS)}
        href={links.goal(filed.goalId)}
        scroll={false}
      >
        {filed.title}
      </Link>
      , but its assignment failed: {filed.text}
    </span>
    <button
      className={cn(
        "rounded-[0.3125rem] underline underline-offset-2",
        TOUCH_TARGET,
        FOCUS,
      )}
      disabled={filed.attempt !== undefined}
      onClick={() => {
        onRetry(filed.goalId);
      }}
      type="button"
    >
      {filed.attempt === undefined
        ? "Retry the assignment"
        : "Retrying the assignment…"}
    </button>
  </div>
);

/**
 * J and K over the view's order: the task moved to stays in the DOM
 * (`selected`, which each lane keeps) and takes the focus once it renders,
 * wherever the lanes have scrolled.
 */
const useTaskWalk = (
  listRef: RefObject<HTMLElement | null>,
  order: readonly string[],
) => {
  const [walk, setWalk] = useState<{
    readonly id: string;
    readonly step: number;
  }>();
  useEffect(() => {
    if (walk === undefined) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-goal-id="${CSS.escape(walk.id)}"]`)
      ?.focus();
  }, [listRef, walk]);
  return {
    onMove: (key: "next" | "previous", focused?: string) => {
      const id = movedFocusOf(order, focused, key);
      if (id !== undefined)
        setWalk((last) => ({ id, step: (last?.step ?? 0) + 1 }));
    },
    selected: walk?.id,
  };
};

/**
 * The create line's adds, to the scope and assignee the filters name. A
 * task the Node filed whose assignment failed shows with its Retry
 * (`useFiled`); `report` hears every outcome.
 */
const useTaskAdd = (
  {
    change,
    report,
    roster,
    state,
  }: Pick<
    ReturnType<typeof useTaskChanges>,
    "change" | "report" | "roster" | "state"
  >,
  filter: GoalFilter,
) => {
  const { filed, retry, setFiled } = useFiled(change, roster.viewerId);
  const { assigneeId, project } = filter;
  const add = addGoalTo(
    { change, state },
    {
      actorId: roster.viewerId,
      assigneeId,
      projectId: project === WORKSPACE_SCOPE ? undefined : project,
    },
  );
  const handleAdd = (
    draft: GoalDraft,
    onOutcome: (outcome: GoalOutcome) => void,
  ) => {
    add(draft, (outcome) => {
      report(outcome);
      if (outcome.status === "filed")
        setFiled({
          ...outcome,
          ...(assigneeId === undefined ? {} : { assigneeId }),
          title: draft.text,
        });
      onOutcome(outcome);
    });
  };
  return { filed, handleAdd, handleRetry: retry };
};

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
