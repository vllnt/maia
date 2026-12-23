"use client";

import {
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@vllnt/ui";
import { Columns3, Inbox, List } from "lucide-react";
import type { RefObject } from "react";

import { FOCUS, TOUCH_TARGET } from "../../../rows";
import { type Principal, PrincipalPicker } from "../../people";
import { BOARD_COLUMNS, columnLabelOf } from "../model";
import {
  GOAL_PRIORITIES,
  type GoalColumnId,
  type GoalFilter,
  type GoalLayout,
  type GoalPriority,
  WORKSPACE_SCOPE,
} from "../model";

import { OwnerFace, principalIn } from "./items";

const ALL = "all";

export const CONTROL = `h-7 rounded-[0.4375rem] border border-[oklch(var(--shell-divider))] bg-transparent px-2 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))] ${TOUCH_TARGET}`;

/** A filter's new value; undefined clears it. */
type FilterChange = (value?: string) => void;

const FilterSelect = ({
  label,
  onChange,
  options,
  value,
}: {
  readonly label: string;
  readonly onChange: FilterChange;
  readonly options: readonly {
    readonly label: string;
    readonly value: string;
  }[];
  readonly value?: string;
}) => (
  <Select
    onValueChange={(next) => {
      onChange(next === ALL ? undefined : next);
    }}
    value={value ?? ALL}
  >
    <SelectTrigger
      aria-label={label}
      className={cn(CONTROL, "w-auto min-w-[7.5rem] gap-x-1", FOCUS)}
    >
      <SelectValue />
    </SelectTrigger>
    <SelectContent>
      <SelectItem value={ALL}>{`Any ${label.toLowerCase()}`}</SelectItem>
      {options.map((option) => (
        <SelectItem key={option.value} value={option.value}>
          {option.label}
        </SelectItem>
      ))}
    </SelectContent>
  </Select>
);

const STATE_OPTIONS = BOARD_COLUMNS.map((id) => ({
  label: columnLabelOf(id),
  value: id,
}));

const isColumn = (value: string): value is GoalColumnId =>
  STATE_OPTIONS.some((option) => option.value === value);

const PRIORITY_OPTIONS = GOAL_PRIORITIES.map((priority) => ({
  label: `${priority.charAt(0).toUpperCase()}${priority.slice(1)}`,
  value: priority,
}));

const priorityIn = (value?: string): GoalPriority | undefined =>
  GOAL_PRIORITIES.find((priority) => priority === value);

/** A task's priority, urgent to low (`P` then `1` to `4` sets it by key). */
export const PrioritySelect = ({
  label,
  onChange,
  value,
}: {
  readonly label: string;
  readonly onChange: (priority: GoalPriority) => void;
  readonly value: GoalPriority;
}) => (
  <Select
    onValueChange={(next) => {
      onChange(priorityIn(next) ?? value);
    }}
    value={value}
  >
    <SelectTrigger
      aria-label={label}
      className={cn(CONTROL, "w-auto min-w-[6.5rem] gap-x-1", FOCUS)}
    >
      <SelectValue />
    </SelectTrigger>
    <SelectContent>
      {PRIORITY_OPTIONS.map((option, index) => (
        <SelectItem key={option.value} value={option.value}>
          {`${option.label}  ${String(index + 1)}`}
        </SelectItem>
      ))}
    </SelectContent>
  </Select>
);

/** The "Needs you" chip: a toggle that narrows the list to goals waiting on a person. */
const NeedsYouChip = ({
  count,
  onToggle,
  pressed,
}: {
  readonly count: number;
  readonly onToggle: () => void;
  readonly pressed: boolean;
}) => (
  <button
    aria-pressed={pressed}
    className={cn(
      CONTROL,
      "flex items-center gap-x-1.5",
      pressed &&
        "border-[oklch(var(--status-needs-you)/0.6)] bg-[oklch(var(--status-needs-you)/0.12)] text-[oklch(var(--status-needs-you))]",
      FOCUS,
    )}
    onClick={onToggle}
    type="button"
  >
    <span
      aria-hidden="true"
      className="h-2 w-2 rounded-full bg-[oklch(var(--status-needs-you))]"
    />
    <span>Needs you</span>
    <span className="tabular-nums">{count}</span>
  </button>
);

/** "Assigned to me": goals the viewer or one of the viewer's Teams owns. */
const MineChip = ({
  onToggle,
  pressed,
}: {
  readonly onToggle: () => void;
  readonly pressed: boolean;
}) => (
  <button
    aria-pressed={pressed}
    className={cn(
      CONTROL,
      pressed &&
        "border-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-text-primary))]",
      FOCUS,
    )}
    onClick={onToggle}
    type="button"
  >
    Assigned to me
  </button>
);

/** One principal's goals, chosen from the shared People, Agents and Teams picker. */
const AssigneeFilter = ({
  onChange,
  principals,
  value,
}: {
  readonly onChange: FilterChange;
  readonly principals: readonly Principal[];
  readonly value?: string;
}) => {
  const owner = principalIn(principals, value);
  return (
    <PrincipalPicker
      label="Assignee"
      multiple={false}
      onChange={(ids) => {
        onChange(ids.at(-1));
      }}
      principals={principals}
      selected={value === undefined ? [] : [value]}
    >
      <button
        aria-label={`Assignee: ${owner?.name ?? "any"}`}
        className={cn(CONTROL, "flex items-center gap-x-1.5", FOCUS)}
        type="button"
      >
        {owner === undefined ? null : <OwnerFace owner={owner} />}
        {owner?.name ?? "Any assignee"}
      </button>
    </PrincipalPicker>
  );
};

/** The whole Workspace or one Project. */
const ScopeSelect = ({
  filter,
  onChange,
  projects,
}: {
  readonly filter: GoalFilter;
  readonly onChange: (filter: GoalFilter) => void;
  readonly projects: readonly { readonly id: string; readonly name: string }[];
}) => (
  <FilterSelect
    label="Scope"
    onChange={(project) => {
      onChange({ ...filter, project });
    }}
    options={[
      { label: "Workspace", value: WORKSPACE_SCOPE },
      ...projects.map((project) => ({
        label: project.name,
        value: project.id,
      })),
    ]}
    value={filter.project}
  />
);

type FilterProps = {
  readonly filter: GoalFilter;
  readonly onChange: (filter: GoalFilter) => void;
};

/** `/`: the title search; Escape leaves it. */
const SearchField = ({ filter, onChange }: FilterProps) => (
  <input
    aria-label="Search tasks"
    className={cn(
      CONTROL,
      "w-full min-w-0 text-[oklch(var(--shell-text-primary))] placeholder:text-[oklch(var(--shell-text-placeholder))] sm:w-48",
      FOCUS,
    )}
    onChange={(event) => {
      const query = event.target.value;
      onChange({ ...filter, query: query === "" ? undefined : query });
    }}
    onKeyDown={(event) => {
      if (event.key === "Escape") event.currentTarget.blur();
    }}
    placeholder="Search  /"
    type="search"
    value={filter.query ?? ""}
  />
);

const PriorityStateFilters = ({ filter, onChange }: FilterProps) => (
  <>
    <FilterSelect
      label="Priority"
      onChange={(priority) => {
        onChange({ ...filter, priority: priorityIn(priority) });
      }}
      options={PRIORITY_OPTIONS}
      value={filter.priority}
    />
    <FilterSelect
      label="State"
      onChange={(column) => {
        onChange({
          ...filter,
          column: column !== undefined && isColumn(column) ? column : undefined,
        });
      }}
      options={STATE_OPTIONS}
      value={filter.column}
    />
  </>
);

/** The filter bar: search, Needs you, Assigned to me, scope (with `projects`), assignee, label, priority and state, each "any" by default. */
export const GoalFilters = ({
  filter,
  filtersRef,
  labels,
  mineIds,
  needsYouCount,
  onChange,
  principals,
  projects,
}: {
  readonly filter: GoalFilter;
  /** The bar, which `F` and `/` focus into. */
  readonly filtersRef?: RefObject<HTMLDivElement | null>;
  readonly labels: readonly string[];
  /** What "Assigned to me" keeps: the viewer's id and their Teams' ids. */
  readonly mineIds: readonly string[];
  /** The goals waiting on a person under the other filters. */
  readonly needsYouCount: number;
  readonly onChange: (filter: GoalFilter) => void;
  /** The Workspace's People, Agents and Teams, for the assignee filter. */
  readonly principals: readonly Principal[];
  readonly projects?: readonly { readonly id: string; readonly name: string }[];
}) => (
  <div
    aria-label="Filters"
    className="flex flex-wrap items-center gap-2"
    ref={filtersRef}
    role="group"
  >
    <SearchField filter={filter} onChange={onChange} />
    <NeedsYouChip
      count={needsYouCount}
      onToggle={() => {
        onChange({ ...filter, needsYou: filter.needsYou !== true });
      }}
      pressed={filter.needsYou === true}
    />
    <MineChip
      onToggle={() => {
        onChange({
          ...filter,
          assigneeIds: filter.assigneeIds === undefined ? mineIds : undefined,
        });
      }}
      pressed={filter.assigneeIds !== undefined}
    />
    {projects === undefined ? null : (
      <ScopeSelect filter={filter} onChange={onChange} projects={projects} />
    )}
    <AssigneeFilter
      onChange={(assigneeId) => {
        onChange({ ...filter, assigneeId });
      }}
      principals={principals}
      value={filter.assigneeId}
    />
    <FilterSelect
      label="Label"
      onChange={(label) => {
        onChange({ ...filter, label });
      }}
      options={labels.map((label) => ({ label, value: label }))}
      value={filter.label}
    />
    <PriorityStateFilters filter={filter} onChange={onChange} />
  </div>
);

/** List, Board or Triage, as a group of toggle buttons (Tab reaches each); `V` cycles it. */
export const LayoutToggle = ({
  layout,
  onChange,
}: {
  readonly layout: GoalLayout;
  readonly onChange: (layout: GoalLayout) => void;
}) => (
  <div
    aria-label="Layout"
    className="flex shrink-0 rounded-[0.5rem] border border-[oklch(var(--shell-divider))] p-0.5"
    role="group"
  >
    {(
      [
        ["list", "List", List],
        ["board", "Board", Columns3],
        ["triage", "Triage", Inbox],
      ] as const
    ).map(([value, label, Icon]) => (
      <button
        aria-pressed={layout === value}
        className={cn(
          "flex h-6 items-center justify-center gap-x-1.5 rounded-[0.375rem] px-2 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]",
          TOUCH_TARGET,
          layout === value &&
            "bg-[oklch(var(--shell-bubble-bg))] text-[oklch(var(--shell-text-primary))]",
          FOCUS,
        )}
        key={value}
        onClick={() => {
          onChange(value);
        }}
        type="button"
      >
        <Icon aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
        {label}
      </button>
    ))}
  </div>
);
