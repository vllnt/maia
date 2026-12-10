"use client";

import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useState,
} from "react";

import {
  AlertDialogTrigger,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@vllnt/ui";
import { Check, Plus, Search, Star } from "lucide-react";

import { TOUCH_TARGET } from "../../../rows";
import { ExecutorIcon } from "../../executor-icon";
import { ShellLink } from "../../navigation";
import { sectionHref, TONE_TEXT } from "../../settings";

import { FAVORITES_TAB, type ModelRow, optionId } from "./columns";
import { ItemLabel } from "./item-label";
import { nextIndex, plainKey } from "./keys";
import {
  NEW_SESSION_WITH,
  type PickerChange,
  type PickerItem,
  type PickerSection,
  sandboxExitOf,
} from "./rules";

export const SURFACE =
  "border border-[oklch(var(--shell-divider))] bg-[oklch(var(--popover))] rounded-[var(--radius-surface)] !shadow-none !backdrop-blur-none";

export const CONTROL = `rounded-[var(--radius-control)] text-[length:var(--shell-fs-row)] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[oklch(var(--shell-text-primary))] hover:bg-[oklch(var(--shell-row-hover))] disabled:opacity-60 ${TOUCH_TARGET}`;

const ACTIVE =
  "border-[oklch(var(--shell-rail-row-active-border))] bg-[oklch(var(--shell-rail-row-active))]";

export const NOTE =
  "m-0 px-2 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]";

const ROW_HEIGHT = "h-8 [@media(pointer:coarse)]:h-11";
const PICK_ROW = `${CONTROL} ${ROW_HEIGHT} flex shrink-0 items-center border border-transparent`;

type HarnessTabProps = {
  readonly base: string;
  readonly onTab: (id: string) => void;
  readonly rows: readonly PickerItem[];
  readonly tab: string;
};

const HarnessTab = ({
  base,
  item,
  onTab,
  tab,
}: Omit<HarnessTabProps, "rows"> & {
  readonly item?: PickerItem;
}) => {
  const id = item?.value ?? FAVORITES_TAB;
  const title =
    item === undefined
      ? undefined
      : [item.label, item.reason].filter(Boolean).join(" · ");
  return (
    <button
      aria-controls={`${base}-tab-panel`}
      aria-label={title}
      aria-selected={tab === id}
      className={cn(
        CONTROL,
        "flex h-8 shrink-0 items-center justify-center gap-x-1 border-b-2 border-transparent px-2",
        tab === id && "border-b-[oklch(var(--shell-text-primary))]",
      )}
      id={`${base}-tab-${id}`}
      onClick={() => {
        onTab(id);
      }}
      role="tab"
      tabIndex={tab === id ? 0 : -1}
      title={title}
      type="button"
    >
      {item === undefined ? (
        <>
          <Star aria-hidden="true" className="size-3.5" /> Favorites
        </>
      ) : (
        <ExecutorIcon
          decorative
          executorId={item.executorId ?? item.value}
          size={15}
        />
      )}
      {item?.tone === undefined ? null : (
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 rounded-[var(--radius-control)] bg-current",
            TONE_TEXT[item.tone],
          )}
          data-tone={item.tone}
        />
      )}
    </button>
  );
};

export const HarnessTabs = ({ base, onTab, rows, tab }: HarnessTabProps) => {
  const ids = [FAVORITES_TAB, ...rows.map(({ value }) => value)];
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!plainKey(event)) return;
    const step =
      event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (step === 0) return;
    const index = (ids.indexOf(tab) + step + ids.length) % ids.length;
    const next = ids[index];
    if (next === undefined) return;
    event.preventDefault();
    onTab(next);
    const buttons =
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons[index]?.focus();
  };
  return (
    <div className="order-2 flex gap-x-1 border-b border-[oklch(var(--shell-divider))]">
      <div
        aria-label="Harness"
        className="flex min-w-0 gap-x-1 overflow-x-auto"
        onKeyDown={onKeyDown}
        role="tablist"
        tabIndex={-1}
      >
        <HarnessTab base={base} onTab={onTab} tab={tab} />
        {rows.map((item) => (
          <HarnessTab
            base={base}
            item={item}
            key={item.value}
            onTab={onTab}
            tab={tab}
          />
        ))}
      </div>
      <ShellLink
        aria-label="Add connection"
        className={cn(
          CONTROL,
          "ml-auto flex size-8 shrink-0 items-center justify-center",
        )}
        href={sectionHref("clis")}
        title="Add connection"
      >
        <Plus aria-hidden="true" className="size-4" />
      </ShellLink>
    </div>
  );
};

type ModelKeys = (event: KeyboardEvent<HTMLElement>) => void;

export const ModelSearch = ({
  activeId,
  base,
  inputRef,
  onKeys,
  onQuery,
  query,
}: {
  readonly activeId?: string | undefined;
  readonly base: string;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly onKeys: ModelKeys;
  readonly onQuery: (value: string) => void;
  readonly query: string;
}) => (
  <label className="order-1 flex items-center gap-x-2 rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] px-2 focus-within:ring-2 focus-within:ring-[oklch(var(--shell-text-primary))]">
    <Search
      aria-hidden="true"
      className="size-3.5 shrink-0 text-[oklch(var(--shell-text-muted))]"
    />
    <span className="sr-only">Search models</span>
    <input
      aria-activedescendant={activeId}
      aria-autocomplete="list"
      aria-controls={`${base}-models`}
      aria-expanded="true"
      autoComplete="off"
      className={cn(
        "h-8 w-full min-w-0 bg-transparent text-base outline-none placeholder:text-[oklch(var(--shell-text-muted))] md:text-[length:var(--shell-fs-row)]",
        TOUCH_TARGET,
      )}
      onChange={(event) => {
        onQuery(event.target.value);
      }}
      onKeyDown={onKeys}
      placeholder="Search models"
      ref={inputRef}
      role="combobox"
      spellCheck={false}
      value={query}
    />
  </label>
);

type ModelListProps = {
  readonly activeId?: string | undefined;
  readonly base: string;
  readonly digits: readonly (string | undefined)[];
  readonly favorites: Pick<ReadonlySet<string>, "has">;
  readonly global: boolean;
  readonly onFavorite: (row: ModelRow) => void;
  readonly onKeys: ModelKeys;
  readonly onPick: (row: ModelRow) => void;
  readonly rows: readonly ModelRow[];
};

const modelOption = (row: ModelRow, index: number, props: ModelListProps) => {
  const { activeId, base, digits, global, onPick } = props;
  const digit = digits[index];
  const id = optionId(base, row);
  return (
    <button
      aria-disabled={row.item.disabled || undefined}
      aria-keyshortcuts={digit}
      aria-label={
        global ? `${row.item.label}, ${row.harness.label}` : undefined
      }
      aria-selected={row.item.checked}
      className={cn(
        PICK_ROW,
        "w-full gap-x-1.5 px-2 text-left aria-disabled:opacity-60",
        (row.item.checked || id === activeId) && ACTIVE,
      )}
      id={id}
      key={row.id}
      onClick={() => {
        onPick(row);
      }}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      role="option"
      tabIndex={-1}
      title={
        row.switches ? `${NEW_SESSION_WITH} ${row.item.label}` : row.item.reason
      }
      type="button"
    >
      {global ? (
        <ExecutorIcon decorative executorId={row.harness.value} size={15} />
      ) : null}
      <ItemLabel item={row.item} />
      {row.switches ? <span className={NOTE}>New Session</span> : null}
      {row.item.checked ? (
        <Check aria-hidden="true" className="ml-auto size-3.5 shrink-0" />
      ) : null}
      {digit === undefined ? null : (
        <kbd
          aria-hidden="true"
          className="ml-auto shrink-0 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]"
        >
          {digit}
        </kbd>
      )}
    </button>
  );
};

export const ModelList = (props: ModelListProps) => {
  const { activeId, base, favorites, onFavorite, onKeys, rows } = props;
  return (
    <div
      className="grid max-h-56 grid-cols-[minmax(0,1fr)_auto] gap-x-1 overflow-y-auto overscroll-contain"
      data-model-scroll
    >
      <div
        aria-activedescendant={activeId}
        aria-label="Model"
        className={cn(CONTROL, "flex min-w-0 flex-col hover:bg-transparent")}
        id={`${base}-models`}
        onKeyDown={onKeys}
        role="listbox"
        tabIndex={0}
      >
        {rows.map((row, index) => modelOption(row, index, props))}
      </div>
      <div className="flex flex-col">
        {rows.map((row) =>
          row.listed ? (
            <button
              aria-label={`Favorite ${row.item.label}, ${row.harness.label}`}
              aria-pressed={favorites.has(row.id)}
              className={cn(
                PICK_ROW,
                "w-8 justify-center",
                favorites.has(row.id) && ACTIVE,
              )}
              key={row.id}
              onClick={() => {
                onFavorite(row);
              }}
              type="button"
            >
              <Star
                aria-hidden="true"
                className="size-3.5"
                fill={favorites.has(row.id) ? "currentColor" : "none"}
              />
            </button>
          ) : (
            <span className={ROW_HEIGHT} key={row.id} />
          ),
        )}
      </div>
    </div>
  );
};

const effortKeys =
  (choices: readonly boolean[]) => (event: KeyboardEvent<HTMLDivElement>) => {
    if (!plainKey(event)) return;
    const step =
      event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (step === 0) return;
    const buttons = [...event.currentTarget.querySelectorAll("button")];
    const index = nextIndex(
      choices,
      buttons.indexOf(event.target as HTMLButtonElement),
      step,
    );
    if (index === undefined) return;
    event.preventDefault();
    buttons[index]?.focus();
  };

export const EffortBar = ({
  enabled,
  groupRef,
  onPick,
  section,
}: {
  readonly enabled: boolean;
  readonly groupRef: RefObject<HTMLDivElement | null>;
  readonly onPick: (item: PickerItem) => void;
  readonly section: PickerSection;
}) => {
  const [focused, setFocused] = useState<number>();
  const choices = section.items.map((item) => enabled && !item.disabled);
  const stop = [
    focused,
    section.items.findIndex(({ checked }) => checked),
    choices.indexOf(true),
  ].find((index) => index !== undefined && choices[index] === true);
  return (
    <div>
      <p className={NOTE}>
        Effort{section.note === undefined ? "" : ` · ${section.note}`}
      </p>
      <div
        aria-label="Effort"
        className="flex gap-x-0.5 overflow-x-auto"
        onKeyDown={effortKeys(choices)}
        ref={groupRef}
        role="radiogroup"
        tabIndex={-1}
      >
        {section.items.map((item, index) => (
          <button
            aria-checked={item.checked}
            className={cn(
              CONTROL,
              "flex min-h-8 flex-1 shrink-0 flex-col items-center justify-center whitespace-nowrap border border-[oklch(var(--shell-divider))] px-1.5",
              item.checked && ACTIVE,
            )}
            disabled={!choices[index]}
            key={item.value}
            onClick={() => {
              onPick(item);
            }}
            onFocus={() => {
              setFocused(index);
            }}
            role="radio"
            tabIndex={index === stop ? 0 : -1}
            type="button"
          >
            {item.label}
            {item.reason === undefined ? null : (
              <span className="text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]">
                {item.reason}
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
};

export const FooterPopover = ({
  children,
  label,
  name = label,
}: {
  readonly children: ReactNode;
  readonly label: string;
  readonly name?: string;
}) => (
  <Popover>
    <PopoverTrigger className={cn(CONTROL, "min-h-8 shrink-0 px-2")}>
      {label}
    </PopoverTrigger>
    <PopoverContent
      aria-label={name}
      className={cn(
        SURFACE,
        "z-[60] max-h-[min(50dvh,20rem)] w-[min(21rem,calc(100vw-1.5rem))] space-y-2 overflow-y-auto p-2",
      )}
      material="solid"
      side="top"
    >
      {children}
    </PopoverContent>
  </Popover>
);

export const FooterSection = ({
  confirmSandboxExit,
  onChange,
  section,
}: {
  readonly confirmSandboxExit?: boolean;
  readonly onChange: (change: PickerChange) => void;
  readonly section: PickerSection;
}) => {
  const label = section.id === "permission" ? "Access" : section.label;
  return (
    <div aria-label={label} className="space-y-1" role="group">
      <p className={NOTE}>
        {label}
        {section.note === undefined ? "" : ` · ${section.note}`}
      </p>
      <div className="flex flex-wrap gap-1">
        {section.items.map((item) => {
          const change = { kind: section.id, value: item.value };
          const button = (
            <button
              aria-pressed={item.checked}
              className={cn(
                CONTROL,
                "min-h-8 border border-[oklch(var(--shell-divider))] px-2",
                item.checked && ACTIVE,
              )}
              disabled={item.disabled}
              key={item.value}
              onClick={() => {
                onChange(change);
              }}
              title={item.reason}
              type="button"
            >
              {item.label}
            </button>
          );
          return confirmSandboxExit === true &&
            sandboxExitOf(change, [section]) !== undefined ? (
            <AlertDialogTrigger asChild key={item.value}>
              {button}
            </AlertDialogTrigger>
          ) : (
            button
          );
        })}
      </div>
    </div>
  );
};
