"use client";

import { type KeyboardEvent, useState } from "react";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
  Dialog,
  DialogContent,
  DialogTitle,
} from "@vllnt/ui";

import { keyLabelOf } from "../frame";

import { FILTER_HINTS } from "./filters";
import {
  defaultPickOf,
  type LauncherGroup,
  type LauncherItem,
  rankLauncher,
} from "./rank";

export type LauncherMode = "all" | "pick-project";

export type LauncherProps = {
  readonly isMac: boolean;
  /** Everything the launcher can find; in pick-project mode, the Projects alone. */
  readonly items: readonly LauncherItem[];
  readonly mode: LauncherMode;
  /** Backspace on an empty query in the Project step: back to the full launcher. */
  readonly onBack: () => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (item: LauncherItem) => void;
  readonly open: boolean;
  readonly recents: readonly string[];
};

const PLACEHOLDER: Readonly<Record<LauncherMode, string>> = {
  all: "Search Projects, Sessions, Agents, Routines, pages and Settings…",
  "pick-project": "In which Project?",
};

const Row = ({
  isMac,
  item,
  onPick,
}: {
  readonly isMac: boolean;
  readonly item: LauncherItem;
  readonly onPick: (item: LauncherItem) => void;
}) => (
  <CommandItem
    className="gap-x-3 text-[length:var(--shell-fs-row)]"
    // A press on a row would move the focus to the dialog; the query keeps
    // it, so a click on New Session leaves the Project step's field focused.
    onMouseDown={(event) => {
      event.preventDefault();
    }}
    onSelect={() => {
      onPick(item);
    }}
    value={item.id}
  >
    <span className="min-w-0 flex-1 truncate">{item.title}</span>
    {item.subtitle === undefined ? null : (
      <span className="max-w-[40%] truncate text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]">
        {item.subtitle}
      </span>
    )}
    {item.shortcut.length === 0 ? null : (
      <CommandShortcut>
        {item.shortcut.map((key) => keyLabelOf(key, isMac)).join(" ")}
      </CommandShortcut>
    )}
  </CommandItem>
);

const KEY =
  "inline-flex h-5 min-w-5 items-center justify-center rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] px-1 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-primary))]";

/** One key hint in the footer: its key chip and what it does. */
const Hint = ({
  action,
  className = "",
  keys,
}: {
  readonly action: string;
  readonly className?: string;
  readonly keys: readonly string[];
}) => (
  <span className={`inline-flex min-w-0 items-center gap-x-1 ${className}`}>
    {keys.map((key) => (
      <kbd className={KEY} key={key}>
        {key}
      </kbd>
    ))}
    <span className="truncate">{action}</span>
  </span>
);

/**
 * The footer: how to move, what Enter does on the selected row, how to
 * leave. A phone keeps the Enter and Back hints and the count.
 */
const Footer = ({
  count,
  mode,
  selected,
}: {
  readonly count: number;
  readonly mode: LauncherMode;
  readonly selected?: LauncherItem;
}) => (
  <footer className="flex h-8 items-center gap-x-4 whitespace-nowrap border-t border-[oklch(var(--shell-divider))] px-3 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]">
    <Hint action="Navigate" className="max-sm:hidden" keys={["↑", "↓"]} />
    {selected === undefined ? null : (
      <Hint action={selected.title} keys={["↵"]} />
    )}
    {mode === "pick-project" ? <Hint action="Back" keys={["⌫"]} /> : null}
    <Hint action="Close" className="max-sm:hidden" keys={["Esc"]} />
    <span className="ml-auto shrink-0 tabular-nums">
      {count} {count === 1 ? "result" : "results"}
    </span>
  </footer>
);

/** The step the Project list belongs to, shown as a chip above the query. */
const StepChip = () => (
  <div className="flex items-center gap-x-1.5 px-3 pt-2.5 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]">
    <span className={KEY}>New Session</span>
    <span aria-hidden="true">›</span>
  </div>
);

/**
 * The typed filters, under an empty query: each a chip that types its
 * prefix into the query, so the person learns the words by using them.
 */
const FilterHints = ({
  onType,
}: {
  readonly onType: (query: string) => void;
}) => (
  <div
    aria-label="Filters"
    className="flex flex-wrap items-center gap-1.5 border-b border-[oklch(var(--shell-divider))] px-3 py-2 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]"
    role="group"
  >
    <span>Filter:</span>
    {FILTER_HINTS.map(({ example, label }) => (
      <button
        className="inline-flex items-center gap-x-1 rounded-[var(--radius-control)] px-1 outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]"
        key={example}
        onClick={() => {
          onType(example.endsWith(":") ? example : `${example} `);
        }}
        // The query keeps the focus, so the person types the value next.
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        type="button"
      >
        <kbd className={KEY}>{example}</kbd>
        <span>{label}</span>
      </button>
    ))}
  </div>
);

/** The ranked groups, each under its header, or a line when nothing matches. */
const Results = ({
  groups,
  isMac,
  onPick,
  query,
}: Pick<LauncherProps, "isMac" | "onPick"> & {
  readonly groups: readonly LauncherGroup[];
  readonly query: string;
}) => (
  <CommandList className="max-h-[min(60vh,26rem)]">
    <CommandEmpty>Nothing matches “{query}”.</CommandEmpty>
    {groups.map((group) => (
      <CommandGroup heading={group.label} key={group.id}>
        {group.items.map((item) => (
          <Row isMac={isMac} item={item} key={item.id} onPick={onPick} />
        ))}
      </CommandGroup>
    ))}
  </CommandList>
);

/**
 * The query, the ranked groups and the selected row: the row the person
 * moved to, else the default (New Session on an empty launcher). A new
 * query drops the moved row; a pick or Backspace on an empty Project step
 * clears both, so the next step starts fresh.
 */
const useSelection = ({
  items,
  mode,
  onBack,
  onPick,
  recents,
}: Pick<LauncherProps, "items" | "mode" | "onBack" | "onPick" | "recents">) => {
  const [query, setQuery] = useState("");
  const [moved, setMoved] = useState<string>();
  const groups = rankLauncher(items, query, recents);
  const rows = groups.flatMap((group) => group.items);
  const selectedId = moved ?? defaultPickOf(groups);
  const reset = () => {
    setQuery("");
    setMoved(undefined);
  };
  return {
    groups,
    handleKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== "Backspace" || query !== "") return;
      if (mode !== "pick-project") return;
      event.preventDefault();
      reset();
      onBack();
    },
    handlePick: (item: LauncherItem) => {
      reset();
      onPick(item);
    },
    handleQuery: (next: string) => {
      setQuery(next);
      setMoved(undefined);
    },
    query,
    rows,
    selected: rows.find(({ id }) => id === selectedId),
    selectedId,
    setMoved,
  };
};

type BodyProps = Omit<LauncherProps, "onOpenChange" | "open">;

/**
 * The launcher's search, results and footer. Its input stays mounted (and
 * focused) across the steps; each step starts with an empty query.
 */
const Body = ({ isMac, items, mode, onBack, onPick, recents }: BodyProps) => {
  const {
    groups,
    handleKeyDown,
    handlePick,
    handleQuery,
    query,
    rows,
    selected,
    selectedId,
    setMoved,
  } = useSelection({ items, mode, onBack, onPick, recents });
  return (
    <Command
      loop
      onValueChange={setMoved}
      shouldFilter={false}
      value={selectedId ?? ""}
    >
      {mode === "pick-project" ? <StepChip /> : null}
      <CommandInput
        onKeyDown={handleKeyDown}
        onValueChange={handleQuery}
        placeholder={PLACEHOLDER[mode]}
        value={query}
      />
      {mode === "all" && query === "" ? (
        <FilterHints onType={handleQuery} />
      ) : null}
      <Results
        groups={groups}
        isMac={isMac}
        onPick={handlePick}
        query={query}
      />
      <Footer
        count={rows.length}
        mode={mode}
        {...(selected === undefined ? {} : { selected })}
      />
    </Command>
  );
};

/**
 * The Cmd+K launcher, the app's front door: a search over the Workspace,
 * grouped with headers, recent picks first, New Session selected when it
 * opens empty. New Session leads to the step "In which Project?" (No
 * Project first); Backspace on its empty query goes back. Arrow keys move,
 * Enter picks, Esc closes; the query starts empty each time it opens.
 */
export const Launcher = ({ onOpenChange, open, ...body }: LauncherProps) => (
  <Dialog onOpenChange={onOpenChange} open={open}>
    <DialogContent
      aria-describedby={undefined}
      className="top-[12vh] max-w-xl translate-y-0 overflow-hidden p-0"
    >
      <DialogTitle className="sr-only">
        {body.mode === "all" ? "Launcher" : "New Session"}
      </DialogTitle>
      <Body {...body} />
    </DialogContent>
  </Dialog>
);
