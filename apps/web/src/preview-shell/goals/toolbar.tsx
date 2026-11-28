"use client";

import { type RefObject, useEffect, useRef, useState } from "react";

import {
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@vllnt/ui";
import { Columns3, List, Plus } from "lucide-react";

import { type Principal, PrincipalPicker } from "../people";

import { BOARD_COLUMNS, columnLabelOf } from "./board";
import { META, OwnerFace, principalIn } from "./items";
import { goalKeyOf, movedFocusOf } from "./keys";
import {
  type GoalColumnId,
  type GoalFilter,
  type GoalLayout,
  WORKSPACE_SCOPE,
} from "./model";

const ALL = "all";
const FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]";
const CONTROL =
  "h-7 rounded-[0.4375rem] border border-[oklch(var(--shell-divider))] bg-transparent px-2 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]";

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

const STATE_OPTIONS = [...BOARD_COLUMNS, "cancelled" as const].map((id) => ({
  label: columnLabelOf(id),
  value: id,
}));

const isColumn = (value: string): value is GoalColumnId =>
  STATE_OPTIONS.some((option) => option.value === value);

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

/** The filter bar: Needs you, Assigned to me, scope (with `projects`), assignee, label and state, each "any" by default. */
export const GoalFilters = ({
  filter,
  labels,
  mineIds,
  needsYouCount,
  onChange,
  principals,
  projects,
}: {
  readonly filter: GoalFilter;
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
    role="group"
  >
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
  </div>
);

/** List or board, as a two-button segmented control. */
export const LayoutToggle = ({
  layout,
  onChange,
}: {
  readonly layout: GoalLayout;
  readonly onChange: (layout: GoalLayout) => void;
}) => (
  <div
    aria-label="Layout"
    className="flex rounded-[0.5rem] border border-[oklch(var(--shell-divider))] p-0.5"
    role="radiogroup"
  >
    {(
      [
        ["list", "List", List],
        ["board", "Board", Columns3],
      ] as const
    ).map(([value, label, Icon]) => (
      <button
        aria-checked={layout === value}
        className={cn(
          "flex h-6 items-center gap-x-1.5 rounded-[0.375rem] px-2 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]",
          layout === value &&
            "bg-[oklch(var(--shell-bubble-bg))] text-[oklch(var(--shell-text-primary))]",
          FOCUS,
        )}
        key={value}
        onClick={() => {
          onChange(value);
        }}
        role="radio"
        type="button"
      >
        <Icon aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
        {label}
      </button>
    ))}
  </div>
);

/** The "New goal" line: Enter adds the goal, Escape leaves it. */
export const QuickAdd = ({
  focusOnMount = false,
  inputRef,
  onAdd,
  onCancel,
  placeholder = "New goal",
}: {
  /** Focus the line once it shows: the person asked for a new goal. */
  readonly focusOnMount?: boolean;
  readonly inputRef?: RefObject<HTMLInputElement | null>;
  readonly onAdd: (text: string) => void;
  readonly onCancel?: () => void;
  readonly placeholder?: string;
}) => {
  const [text, setText] = useState("");
  useEffect(() => {
    if (focusOnMount) inputRef?.current?.focus();
  }, [focusOnMount, inputRef]);
  return (
    <form
      className="flex h-9 items-center gap-x-2 rounded-[var(--shell-rail-row-radius)] border border-dashed border-[oklch(var(--shell-composer-border))] px-[var(--shell-thread-row-pad-x)] focus-within:border-solid focus-within:bg-[oklch(var(--shell-composer-bg))]"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim() === "") return;
        onAdd(text);
        setText("");
      }}
    >
      <Plus
        aria-hidden="true"
        className="h-3.5 w-3.5 shrink-0 text-[oklch(var(--shell-text-secondary))]"
        strokeWidth={1.5}
      />
      <input
        aria-label={placeholder}
        className="min-w-0 flex-1 bg-transparent text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))] outline-none placeholder:text-[oklch(var(--shell-text-placeholder))]"
        maxLength={120}
        onChange={(event) => {
          setText(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setText("");
            event.currentTarget.blur();
            onCancel?.();
          }
        }}
        placeholder={placeholder}
        ref={inputRef}
        value={text}
      />
      <span
        className={cn(
          META,
          "hidden text-[oklch(var(--shell-text-muted))] sm:inline",
        )}
      >
        Enter to add
      </span>
    </form>
  );
};

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName) ||
    target.closest("[role='listbox'],[role='dialog']") !== null);

const focusedGoalIdOf = () =>
  document.activeElement instanceof HTMLElement
    ? document.activeElement.dataset.goalId
    : undefined;

/** J and K: the focus moves to the next or previous goal link inside `list`. */
const moveFocus = (list: HTMLElement, key: "next" | "previous") => {
  const items = [...list.querySelectorAll<HTMLElement>("[data-goal-id]")];
  const next = movedFocusOf(
    items.map((item) => item.dataset.goalId ?? ""),
    focusedGoalIdOf(),
    key,
  );
  items.find((item) => item.dataset.goalId === next)?.focus();
};

/**
 * The goal keys over `listRef` (each item's link carries `data-goal-id`):
 * J and K move the focus, Enter opens the focused goal (the link itself),
 * S starts it, N focuses the quick-add line this returns a ref for. No key
 * fires while the person types.
 */
export const useGoalKeyboard = (
  listRef: RefObject<HTMLElement | null>,
  onStart: (goalId: string) => void,
) => {
  const addRef = useRef<HTMLInputElement>(null);
  const startRef = useRef(onStart);
  useEffect(() => {
    startRef.current = onStart;
  }, [onStart]);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const command = goalKeyOf({
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        key: event.key,
        metaKey: event.metaKey,
        typing: isTyping(event.target),
      });
      const list = listRef.current;
      if (command === undefined || command === "open" || list === null) return;
      event.preventDefault();
      if (command === "new") addRef.current?.focus();
      else if (command === "start") {
        const id = focusedGoalIdOf();
        if (id !== undefined) startRef.current(id);
      } else moveFocus(list, command);
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [listRef]);
  return addRef;
};
