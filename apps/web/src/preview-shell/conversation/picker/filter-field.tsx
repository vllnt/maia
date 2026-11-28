import { Search } from "lucide-react";
import type { KeyboardEvent, Ref } from "react";

const FIELD =
  "h-8 w-full min-w-0 bg-transparent text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))] outline-none placeholder:text-[oklch(var(--shell-text-muted))]";

/** The keys a field in the menu keeps for itself, so the menu's type-ahead never steals a typed letter. */
const keepsKey = (event: KeyboardEvent<HTMLInputElement>) =>
  event.key.length === 1 ||
  event.key === "Backspace" ||
  event.key === "Delete" ||
  event.key === "ArrowLeft" ||
  event.key === "ArrowRight" ||
  event.key === "Home" ||
  event.key === "End";

/** Keeps a typed key in a field inside the menu; Tab moves between the fields too. */
export const keepFieldKeys = (event: KeyboardEvent<HTMLInputElement>) => {
  if (keepsKey(event) || event.key === "Tab") event.stopPropagation();
};

/**
 * The picker's filter: type to narrow the lists; Arrow Down moves into the
 * list, Enter picks the first match, Escape closes the menu.
 */
export const FilterField = ({
  inputRef,
  onArrowDown,
  onEnter,
  onQueryChange,
  query,
}: {
  readonly inputRef?: Ref<HTMLInputElement>;
  readonly onArrowDown?: () => void;
  readonly onEnter: () => void;
  readonly onQueryChange: (query: string) => void;
  readonly query: string;
}) => (
  <label className="flex items-center gap-x-2 border-b border-[oklch(var(--shell-divider))] px-2">
    <Search
      aria-hidden="true"
      className="h-3.5 w-3.5 shrink-0 text-[oklch(var(--shell-text-muted))]"
      strokeWidth={1.5}
    />
    <span className="sr-only">Filter machines, executors and models</span>
    <input
      autoComplete="off"
      className={FIELD}
      onChange={(event) => {
        onQueryChange(event.target.value);
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown" && onArrowDown !== undefined) {
          event.preventDefault();
          onArrowDown();
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          onEnter();
          return;
        }
        if (keepsKey(event)) event.stopPropagation();
      }}
      placeholder="Filter…"
      ref={inputRef}
      spellCheck={false}
      type="search"
      value={query}
    />
  </label>
);
