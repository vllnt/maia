"use client";

import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useSyncExternalStore,
} from "react";

import { cn } from "@vllnt/ui";
import { Check, Search } from "lucide-react";

import { ExecutorIcon } from "../../executor-icon";
import { TONE_TEXT } from "../../settings";

import type { ColumnRow } from "./columns";
import { ItemLabel } from "./item-label";
import type { PanelColumn, PanelCursor } from "./keys";
import {
  NEW_SESSION_WITH,
  type PickerChange,
  type PickerSection,
} from "./rules";

export const HEADING =
  "px-2 text-[length:var(--shell-fs-caps-rail)] font-[var(--shell-fw-semibold)] uppercase tracking-[var(--shell-caps-tracking)] text-[oklch(var(--shell-text-muted))]";

export const NOTE =
  "m-0 px-2 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-muted))]";

const LISTBOX = "flex flex-col gap-y-0.5 outline-none";

const OPTION =
  "flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-x-2 rounded-md px-2 text-left text-[length:var(--shell-fs-row)] outline-none md:min-h-8 aria-disabled:cursor-default aria-disabled:opacity-60 hover:bg-[oklch(var(--shell-row-hover))] data-[cursor=true]:bg-[oklch(var(--shell-row-hover))] data-[cursor=true]:ring-1 data-[cursor=true]:ring-[oklch(var(--shell-text-muted))]";

const PILL =
  "min-h-11 rounded-md border border-[oklch(var(--shell-composer-border))] px-2 text-[length:var(--shell-fs-row)] outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] disabled:opacity-60 aria-pressed:bg-[oklch(var(--shell-row-hover))] aria-pressed:font-[var(--shell-fw-semibold)] md:min-h-7";

/** The footer's name for each section; Permission reads Access. */
const FOOTER_LABELS: Readonly<Record<string, string>> = {
  permission: "Access",
};

const unsubscribe = (): void => undefined;
const noSubscription = (): (() => void) => unsubscribe;
/** An Apple platform, as `navigator.platform` names it. */
const applePlatform = () => /Mac|iPhone|iPad|iPod/u.test(navigator.platform);
const notApple = () => false;

/** Whether the keys read ⌘ (an Apple platform) or Ctrl; the server draws Ctrl and the browser corrects it. */
const useApple = (): boolean =>
  useSyncExternalStore(noSubscription, applePlatform, notApple);

/** The id of a column's row, for `aria-activedescendant`. */
export const optionId = (base: string, column: PanelColumn, index: number) =>
  `${base}-${column}-${String(index)}`;

/** The id the column names as the row the keys stand on; none outside that column. */
const activeOf = (base: string, column: PanelColumn, cursor: PanelCursor) =>
  cursor.column === column && cursor.index >= 0
    ? optionId(base, column, cursor.index)
    : undefined;

/** One row of a column; the pointer picks it, the keys stand on it, and the focus stays in the column. */
const Option = ({
  children,
  cursor,
  id,
  keys,
  onPick,
  row,
  title,
}: {
  readonly children: ReactNode;
  readonly cursor: boolean;
  readonly id: string;
  /** The keys that pick it from anywhere in the panel, as `aria-keyshortcuts` names them. */
  readonly keys?: string;
  readonly onPick: () => void;
  readonly row: ColumnRow;
  readonly title?: string;
}) => (
  <button
    aria-disabled={row.item.disabled || undefined}
    aria-keyshortcuts={keys}
    aria-selected={row.act === "change" && row.item.checked}
    className={OPTION}
    data-cursor={cursor}
    id={id}
    onClick={() => {
      if (!row.item.disabled) onPick();
    }}
    onMouseDown={(event) => {
      event.preventDefault();
    }}
    role="option"
    tabIndex={-1}
    title={title ?? row.item.reason}
    type="button"
  >
    {children}
  </button>
);

const Checked = ({ row }: { readonly row: ColumnRow }) =>
  row.act === "change" && row.item.checked ? (
    <Check
      aria-hidden="true"
      className="ml-auto h-4 w-4 shrink-0"
      strokeWidth={1.5}
    />
  ) : null;

/** What every column takes: its rows, the cursor, and what a pick or a key press does. */
export type ColumnProps = {
  readonly base: string;
  readonly cursor: PanelCursor;
  readonly onColumnFocus: (column: PanelColumn) => void;
  readonly onKeys: (event: KeyboardEvent<HTMLElement>) => void;
  readonly onPick: (column: PanelColumn, index: number) => void;
  readonly rows: readonly ColumnRow[];
};

/** The words for a rail row: its harness, or the new Session a switch starts on it. */
const railName = ({ act, item }: ColumnRow) =>
  act === "switch"
    ? `${NEW_SESSION_WITH.replace("…", "")} ${item.label}`
    : item.label;

/** The harness rail: the Session's harness, and the others a new Session can start on. */
export const HarnessRail = ({
  base,
  cursor,
  listRef,
  onColumnFocus,
  onKeys,
  onPick,
  rows,
}: ColumnProps & {
  readonly listRef: RefObject<HTMLDivElement | null>;
}) => (
  <div
    aria-activedescendant={activeOf(base, "harness", cursor)}
    aria-label="Harness"
    className={cn(LISTBOX, "flex-row flex-wrap md:flex-col")}
    onFocus={() => {
      onColumnFocus("harness");
    }}
    onKeyDown={onKeys}
    ref={listRef}
    role="listbox"
    tabIndex={0}
  >
    {rows.map((row, index) => (
      <Option
        cursor={cursor.column === "harness" && cursor.index === index}
        id={optionId(base, "harness", index)}
        key={`${row.act}-${row.item.value}`}
        onPick={() => {
          onPick("harness", index);
        }}
        row={row}
        title={
          row.item.reason === undefined
            ? railName(row)
            : `${railName(row)}: ${row.item.reason}`
        }
      >
        <span className="relative flex w-11 justify-center md:w-auto">
          <ExecutorIcon
            decorative
            executorId={row.item.executorId ?? row.item.value}
            size={18}
          />
          {row.item.tone === undefined ? null : (
            <span
              aria-hidden="true"
              className={`absolute -bottom-0.5 -right-0.5 size-1.5 rounded-full bg-current ${TONE_TEXT[row.item.tone]}`}
              data-tone={row.item.tone}
            />
          )}
          <span className="sr-only">{railName(row)}</span>
        </span>
      </Option>
    ))}
  </div>
);

/** The place of a model a Mod+digit picks, as the keys read: ⌘1 or Ctrl+1. */
const DigitHint = ({ index }: { readonly index: number }) => {
  const apple = useApple();
  return index < 9 ? (
    <kbd
      aria-hidden="true"
      className="ml-auto shrink-0 font-sans text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-muted))]"
    >
      {`${apple ? "⌘" : "Ctrl+"}${String(index + 1)}`}
    </kbd>
  ) : null;
};

/** The search field: a combobox over the model list that keeps the focus while the arrows walk the list. */
export const ModelSearch = ({
  base,
  cursor,
  inputRef,
  onColumnFocus,
  onKeys,
  onQuery,
  query,
}: Pick<ColumnProps, "base" | "cursor" | "onColumnFocus" | "onKeys"> & {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly onQuery: (query: string) => void;
  readonly query: string;
}) => (
  <label className="flex items-center gap-x-2 rounded-md border border-[oklch(var(--shell-composer-border))] px-2">
    <Search
      aria-hidden="true"
      className="h-3.5 w-3.5 shrink-0 text-[oklch(var(--shell-text-muted))]"
      strokeWidth={1.5}
    />
    <span className="sr-only">Search models</span>
    <input
      aria-activedescendant={activeOf(base, "model", cursor)}
      aria-autocomplete="list"
      aria-controls={`${base}-models`}
      aria-expanded="true"
      autoComplete="off"
      className="h-9 w-full min-w-0 bg-transparent text-base text-[oklch(var(--shell-text-primary))] outline-none placeholder:text-[oklch(var(--shell-text-muted))] md:h-8 md:text-[length:var(--shell-fs-row)]"
      onChange={(event) => {
        onQuery(event.target.value);
      }}
      onFocus={() => {
        onColumnFocus("model");
      }}
      onKeyDown={onKeys}
      placeholder="Search models"
      ref={inputRef}
      role="combobox"
      spellCheck={false}
      type="text"
      value={query}
    />
  </label>
);

/** The models by name, with a started Session's "New Session with…" ones after them. */
export const ModelList = ({
  base,
  cursor,
  onPick,
  rows,
}: Omit<ColumnProps, "onKeys">) => {
  const switchAt = rows.findIndex(({ act }) => act === "switch");
  return (
    <div
      aria-label="Model"
      className={cn(LISTBOX, "relative max-h-60 overflow-y-auto md:max-h-64")}
      id={`${base}-models`}
      role="listbox"
    >
      {rows.length === 0 ? <p className={NOTE}>No match</p> : null}
      {rows.map((row, index) => (
        <div className="contents" key={`${row.act}-${row.item.value}`}>
          {index === switchAt ? (
            <p className={cn(NOTE, "pt-2")} role="presentation">
              {NEW_SESSION_WITH}
            </p>
          ) : null}
          <Option
            cursor={cursor.column === "model" && cursor.index === index}
            id={optionId(base, "model", index)}
            {...(index < 9
              ? {
                  keys: `Meta+${String(index + 1)} Control+${String(index + 1)}`,
                }
              : {})}
            onPick={() => {
              onPick("model", index);
            }}
            row={row}
          >
            <ItemLabel item={row.item} />
            <Checked row={row} />
            <DigitHint index={index} />
          </Option>
        </div>
      ))}
    </div>
  );
};

/** The effort levels the model takes; the model's own default reads "Default". */
export const EffortList = ({
  base,
  cursor,
  listRef,
  onColumnFocus,
  onKeys,
  onPick,
  rows,
}: ColumnProps & {
  readonly listRef: RefObject<HTMLDivElement | null>;
}) => (
  <div
    aria-activedescendant={activeOf(base, "effort", cursor)}
    aria-label="Effort"
    className={LISTBOX}
    onFocus={() => {
      onColumnFocus("effort");
    }}
    onKeyDown={onKeys}
    ref={listRef}
    role="listbox"
    tabIndex={0}
  >
    {rows.map((row, index) => (
      <Option
        cursor={cursor.column === "effort" && cursor.index === index}
        id={optionId(base, "effort", index)}
        key={row.item.value}
        onPick={() => {
          onPick("effort", index);
        }}
        row={row}
      >
        <span className="min-w-0 truncate">{row.item.label}</span>
        {row.item.reason === undefined ? null : (
          <span className="shrink-0 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-muted))]">
            {row.item.reason}
          </span>
        )}
        <Checked row={row} />
      </Option>
    ))}
  </div>
);

/** One footer section as a row of buttons: access, machine, where it runs, also run on. */
export const FooterSection = ({
  onChange,
  section,
}: {
  readonly onChange: (change: PickerChange) => void;
  readonly section: PickerSection;
}) => {
  const label = FOOTER_LABELS[section.id] ?? section.label;
  return (
    <div aria-label={label} className="flex flex-col gap-y-1" role="group">
      <span className={HEADING}>{label}</span>
      {section.note === undefined ? null : (
        <p className={NOTE}>{section.note}</p>
      )}
      <div className="flex flex-wrap gap-1 px-2">
        {section.items.map((item) => (
          <button
            aria-pressed={item.checked}
            className={PILL}
            disabled={item.disabled}
            key={item.value}
            onClick={() => {
              onChange({ kind: section.id, value: item.value });
            }}
            title={item.reason}
            type="button"
          >
            {item.label}
          </button>
        ))}
      </div>
    </div>
  );
};
