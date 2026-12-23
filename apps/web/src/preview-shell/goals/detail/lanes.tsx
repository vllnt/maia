"use client";

import { cn } from "@vllnt/ui";
import type { ReactNode, RefObject } from "react";

import { WindowedList } from "../../../windowed-list";
import type { GoalLinks } from "../items";
import {
  CAPS,
  GoalActions,
  GoalCard,
  type GoalItemContext,
  GoalRow,
  GoalRowLink,
  META,
} from "../items";
import { LayoutToggle } from "../items";
import type { Goal, GoalColumn, GoalLayout } from "../model";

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

export const GoalsHeader = ({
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

export const GoalsBody = ({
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
