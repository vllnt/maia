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
import { Columns3, Inbox, List, Plus } from "lucide-react";

import { FOCUS, TOUCH_TARGET } from "../../../rows";
import { type Principal, PrincipalPicker } from "../../people";
import { TONE_TEXT } from "../../settings";
import { BOARD_COLUMNS, columnLabelOf } from "../model";
import { goalKeyOf, priorityOfDigit, takesKeys } from "../model";
import {
  GOAL_PRIORITIES,
  type GoalColumnId,
  type GoalFilter,
  type GoalLayout,
  type GoalPriority,
  WORKSPACE_SCOPE,
} from "../model";

import { OwnerFace, principalIn } from "./items";
import type { GoalDraft, GoalOutcome } from "./store";

const ALL = "all";
const CONTROL = `h-7 rounded-[0.4375rem] border border-[oklch(var(--shell-divider))] bg-transparent px-2 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))] ${TOUCH_TARGET}`;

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

type LineDraft = Pick<GoalDraft, "priority" | "text">;

const EMPTY_DRAFT: LineDraft = { priority: "normal", text: "" };

/** The create line's button: the task skips Triage, straight into the Backlog. */
const BacklogButton = ({
  onPress,
}: {
  readonly onPress: (event: { preventDefault: () => void }) => void;
}) => (
  <button
    className={cn(CONTROL, "text-[oklch(var(--shell-text-primary))]", FOCUS)}
    onClick={onPress}
    type="button"
  >
    Add to backlog
  </button>
);

type AddTask = (
  draft: GoalDraft,
  onOutcome: (outcome: GoalOutcome) => void,
) => void;

/** The draft the last create went out for, with its submission. */
type Submitted = {
  readonly draft: LineDraft;
  readonly submission: object;
  readonly triage: boolean;
};

/**
 * The create line's draft. One task files at a time; the line clears once
 * the Node filed it, unless the person already wrote the next, and keeps
 * its text on a refusal. A draft keeps its submission across its retries;
 * an edit, or a new draft of the same words, gets a new one.
 */
const useNewTask = (onAdd: AddTask) => {
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const filing = useRef(false);
  const submitted = useRef<Submitted>(undefined);
  return {
    add: (triage: boolean) => (event: { preventDefault: () => void }) => {
      event.preventDefault();
      if (draft.text.trim() === "" || filing.current) return;
      filing.current = true;
      const kept = submitted.current;
      const submission =
        kept?.draft === draft && kept.triage === triage ? kept.submission : {};
      submitted.current = { draft, submission, triage };
      onAdd({ ...draft, submission, triage }, ({ status }) => {
        filing.current = false;
        if (status === "failed") return;
        submitted.current = undefined;
        setDraft((current) => (current === draft ? EMPTY_DRAFT : current));
      });
    },
    draft,
    setPriority: (priority: GoalPriority) => {
      setDraft((current) => ({ ...current, priority }));
    },
    setText: (text: string) => {
      setDraft((current) => ({ ...current, text }));
    },
  };
};

/**
 * The "New task" line (`C`): the title, then its priority; Enter files it
 * in Triage, Mod+Enter or the button straight into the Backlog, Escape
 * leaves it; a refusal shows under it (`useNewTask`).
 */
export const QuickAdd = ({
  focusOnMount = false,
  inputRef,
  onAdd,
}: {
  /** Focus the line once it shows: the person asked for a new task. */
  readonly focusOnMount?: boolean;
  readonly inputRef?: RefObject<HTMLInputElement | null>;
  readonly onAdd: AddTask;
}) => {
  const { add, draft, setPriority, setText } = useNewTask(onAdd);
  useEffect(() => {
    if (focusOnMount) inputRef?.current?.focus();
  }, [focusOnMount, inputRef]);
  return (
    <form
      className="flex min-h-9 flex-wrap items-center gap-2 rounded-[var(--shell-rail-row-radius)] border border-dashed border-[oklch(var(--shell-composer-border))] px-[var(--shell-thread-row-pad-x)] py-1 focus-within:border-solid focus-within:bg-[oklch(var(--shell-composer-bg))] focus-within:ring-1 focus-within:ring-ring"
      onSubmit={add(true)}
    >
      <Plus
        aria-hidden="true"
        className="h-3.5 w-3.5 shrink-0 text-[oklch(var(--shell-text-secondary))]"
        strokeWidth={1.5}
      />
      <input
        aria-label="New task"
        className={cn(
          "min-w-0 flex-1 basis-40 bg-transparent text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))] outline-none placeholder:text-[oklch(var(--shell-text-placeholder))]",
          TOUCH_TARGET,
        )}
        maxLength={120}
        onChange={(event) => {
          setText(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setText("");
            event.currentTarget.blur();
          } else if (event.key === "Enter" && !event.nativeEvent.isComposing)
            add(!(event.metaKey || event.ctrlKey))(event);
        }}
        placeholder="New task, Enter for Triage"
        ref={inputRef}
        value={draft.text}
      />
      <PrioritySelect
        label="New task priority"
        onChange={setPriority}
        value={draft.priority}
      />
      <BacklogButton onPress={add(false)} />
    </form>
  );
};

/** A refusal in words, read out as it shows; nothing without one. */
export const Refusal = ({ text }: { readonly text?: string }) =>
  text === undefined || text === "" ? null : (
    <p
      className={cn(
        "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)]",
        TONE_TEXT.broken,
      )}
      role="alert"
    >
      {text}
    </p>
  );

const focusedGoalIdOf = () =>
  document.activeElement instanceof HTMLElement
    ? document.activeElement.dataset.goalId
    : undefined;

/** What a key does to the focused task: accept or decline it, or set its priority. */
export type GoalKeyAct =
  "accept" | "decline" | { readonly priority: GoalPriority };

/** `S`: the focus moves to the first action the task allows (its legal changes of state). */
export const focusFirstAction = (root: Element | null | undefined) => {
  root?.querySelector<HTMLElement>("[data-goal-action]")?.focus();
};

/** A key press as `goalKeyOf` reads it; `field` says whether a field takes the keys itself. */
export const goalPressOf = (event: KeyboardEvent, field: boolean) =>
  goalKeyOf({
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    key: event.key,
    metaKey: event.metaKey,
    typing: field,
  });

/**
 * Listens for the Tasks keys on the document while `handle` returns
 * whether it took the press. `P` then `1` to `4` reaches it as a priority;
 * any other key after `P` ends the chord. A taken press stops the frame's
 * own single keys (they skip a prevented press).
 */
export const useGoalKeys = (
  handle: (
    event: KeyboardEvent,
    press: { readonly priority?: GoalPriority },
  ) => boolean,
) => {
  const handleRef = useRef(handle);
  useEffect(() => {
    handleRef.current = handle;
  }, [handle]);
  useEffect(() => {
    let chord = false;
    const onKeyDown = (event: KeyboardEvent) => {
      const digit =
        chord &&
        !takesKeys(event.target) &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey;
      const priority = digit ? priorityOfDigit(event.key) : undefined;
      chord = false;
      const taken = handleRef.current(
        event,
        priority === undefined ? {} : { priority },
      );
      if (!taken) return;
      event.preventDefault();
      chord =
        priority === undefined &&
        goalPressOf(event, takesKeys(event.target)) === "priority";
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);
};

type PageKeys = {
  readonly listRef: RefObject<HTMLElement | null>;
  /** J or K from the focused task, or from none: the page moves over the view's order, rendered or not. */
  readonly onMove: (key: "next" | "previous", focused?: string) => void;
  readonly onTask: (goalId: string, act: GoalKeyAct) => void;
  readonly onView: () => void;
};

/** What the page does with a key on the focused task; false when it takes none. */
const taskKey = (
  key: ReturnType<typeof goalKeyOf>,
  goalId: string,
  onTask: PageKeys["onTask"],
) => {
  const item = document.activeElement;
  switch (key) {
    case "accept":
    case "decline":
      onTask(goalId, key);
      return true;
    case "edit":
    case "assign":
      if (item instanceof HTMLElement) item.click();
      return true;
    case "state":
      focusFirstAction(item?.closest("li:has([data-goal-action])"));
      return true;
    case "priority":
      return true;
    case "filters":
    case "new":
    case "next":
    case "open":
    case "previous":
    case "search":
    case "view":
    case undefined:
      return false;
  }
};

/**
 * The Tasks page keys over `listRef` (each item's link carries
 * `data-goal-id`): V cycles the view, C focuses the create line, F and /
 * the filters and search, J and K move the focus, Enter opens the focused
 * task (the link itself), E and A open it to edit or assign there, S
 * focuses its actions, Y and X accept or decline it, P then 1 to 4 set its
 * priority. No key fires while the person types or a drawer has the focus.
 */
export const useGoalKeyboard = ({
  listRef,
  onMove,
  onTask,
  onView,
}: PageKeys) => {
  const addRef = useRef<HTMLInputElement>(null);
  const filtersRef = useRef<HTMLDivElement>(null);
  useGoalKeys((event, { priority }) => {
    const field =
      takesKeys(event.target) ||
      (event.target instanceof Element &&
        event.target.closest("[role='dialog']") !== null);
    const key = goalPressOf(event, field);
    const list = listRef.current;
    const goalId = focusedGoalIdOf();
    if (priority !== undefined && goalId !== undefined) {
      onTask(goalId, { priority });
      return true;
    }
    if (key === undefined || key === "open" || list === null) return false;
    switch (key) {
      case "view":
        onView();
        break;

      case "new":
        addRef.current?.focus();
        break;

      case "filters":
      case "search":
        filtersRef.current
          ?.querySelector<HTMLElement>(key === "filters" ? "button" : "input")
          ?.focus();
        break;

      case "next":
      case "previous":
        onMove(key, goalId);
        break;

      case "accept":
      case "assign":
      case "decline":
      case "edit":
      case "priority":
      case "state":
        return goalId !== undefined && taskKey(key, goalId, onTask);
    }
    return true;
  });
  return { addRef, filtersRef };
};
