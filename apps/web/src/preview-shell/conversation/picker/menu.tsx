import { Fragment, useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vllnt/ui";

import type { SwitchTarget } from "../..";

import { fieldLetterOf } from "./field-keys";
import { OtherModelField, WorktreeFields } from "./fields";
import { FilterField } from "./filter-field";
import { ItemLabel } from "./item-label";
import {
  FILTER_FROM,
  filterSections,
  firstPick,
  itemCount,
  type PickerChange,
  type PickerItem,
  type PickerSection,
  type PickerSectionId,
  type PickerSummary,
  switchOf,
} from "./rules";
import { PickerTrigger } from "./trigger";
import type { WorktreeChoice } from "./worktree";

export type PickerActions = {
  readonly onChange: (change: PickerChange) => void;
  /** Carries a started Session to another executor or model (`session.switch`); absent hides "New Session with…". */
  readonly onSwitch?: (target: SwitchTarget) => void;
};

export type PickerPanelProps = PickerActions & {
  readonly sections: readonly PickerSection[];
  readonly summary: PickerSummary;
  /** The new worktree's fields, while "Run in" says New worktree; absent hides them. */
  readonly worktree?: WorktreeChoice;
};

const HEADING =
  "text-[length:var(--shell-fs-caps-rail)] font-[var(--shell-fw-semibold)] uppercase tracking-[var(--shell-caps-tracking)] text-muted-foreground";

const NOTE =
  "pt-0 text-[length:var(--shell-fs-meta)] font-normal text-muted-foreground";

const SwitchItems = ({
  onSwitch,
  section,
}: {
  readonly onSwitch: PickerActions["onSwitch"];
  readonly section: PickerSection;
}) =>
  onSwitch === undefined ||
  section.switches === undefined ||
  section.switches.items.length === 0 ? null : (
    <>
      <DropdownMenuLabel className="pb-1 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-muted-foreground">
        {section.switches.label}
      </DropdownMenuLabel>
      {section.switches.items.map((item) => (
        <DropdownMenuItem
          className="gap-x-2"
          key={item.value}
          onSelect={() => {
            onSwitch(switchOf(section.id, item.value));
          }}
        >
          <ItemLabel item={item} />
        </DropdownMenuItem>
      ))}
    </>
  );

const ITEM_SELECTOR = '[role="menuitemcheckbox"]:not([data-disabled])';

/** Sections of two to six short items, set in one row so the menu stays short. */
const ROW_SECTIONS: ReadonlySet<PickerSectionId> = new Set<PickerSectionId>([
  "checkout",
  "effort",
]);

const ROW_ITEM =
  "rounded-md border border-[oklch(var(--shell-composer-border))] px-2 py-1 data-[state=checked]:bg-[oklch(var(--shell-row-hover))] data-[state=checked]:font-[var(--shell-fw-semibold)] [&>span:first-child]:hidden";

/** The sections that take a set: a pick there keeps the menu open. */
const SET_SECTIONS: ReadonlySet<PickerSectionId> = new Set<PickerSectionId>([
  "fanOut",
  "mcp",
  "tools",
]);

/** A pick that keeps the menu open: a new worktree shows its fields below, and a set takes more picks. */
const keepsOpen = ({ id }: PickerSection, { value }: PickerItem) =>
  SET_SECTIONS.has(id) || (id === "checkout" && value === "worktree");

/** A section's heading, with the Alt key that steps it. */
const Heading = ({ section }: { readonly section: PickerSection }) => {
  const letter = fieldLetterOf(section.id);
  return (
    <DropdownMenuLabel className={`${HEADING} flex justify-between gap-x-2`}>
      <span>{section.label}</span>
      {letter === undefined ? null : (
        <kbd className="font-sans normal-case tracking-normal">
          Alt {letter}
        </kbd>
      )}
    </DropdownMenuLabel>
  );
};

/** A section's items: a list, or one row of short pills. */
const SectionItems = ({
  onChange,
  section,
}: Pick<PickerPanelProps, "onChange"> & {
  readonly section: PickerSection;
}) => {
  const row = ROW_SECTIONS.has(section.id);
  const items = section.items.map((item) => (
    <DropdownMenuCheckboxItem
      checked={item.checked}
      className={row ? ROW_ITEM : "gap-x-2"}
      disabled={item.disabled}
      key={item.value}
      onSelect={(event) => {
        if (keepsOpen(section, item)) event.preventDefault();
        onChange({ kind: section.id, value: item.value });
      }}
      {...(row && item.reason !== undefined ? { title: item.reason } : {})}
    >
      {row ? item.label : <ItemLabel item={item} />}
    </DropdownMenuCheckboxItem>
  ));
  return row ? (
    <div
      aria-label={section.label}
      className="flex flex-wrap gap-1 px-2 pb-1"
      role="group"
    >
      {items}
    </div>
  ) : (
    items
  );
};

/** The sections, each with its heading, note, items and actions. */
const Sections = ({
  onChange,
  onSwitch,
  sections,
}: Omit<PickerPanelProps, "summary">) =>
  sections.map((section, index) => (
    <Fragment key={section.id}>
      {index === 0 ? null : <DropdownMenuSeparator />}
      <Heading section={section} />
      {section.note === undefined ? null : (
        <DropdownMenuLabel className={NOTE}>{section.note}</DropdownMenuLabel>
      )}
      <SectionItems onChange={onChange} section={section} />
      {section.other === undefined ? null : (
        <OtherModelField onChange={onChange} other={section.other} />
      )}
      <SwitchItems onSwitch={onSwitch} section={section} />
    </Fragment>
  ));

/**
 * Focuses the filter field as the menu mounts: focus already inside the
 * menu keeps the menu from moving it to the menu itself.
 */
const focusOnMount = (node: HTMLInputElement | null) => {
  node?.focus();
};

/**
 * The picker on a wide window: a dropdown that opens above the row, a
 * section each for machine, executor, model, effort, permission and
 * checkout. A long list gets a filter field that takes the focus on open:
 * type to narrow, Arrow Down into the list, Enter picks the first match.
 */
export const PickerMenu = ({
  onChange,
  onSwitch,
  sections,
  summary,
  worktree,
}: PickerPanelProps) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const content = useRef<HTMLDivElement>(null);
  const filtering = itemCount(sections) > FILTER_FROM;
  const shown = filtering ? filterSections(sections, query) : sections;
  return (
    <DropdownMenu
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      open={open}
    >
      <DropdownMenuTrigger asChild>
        <PickerTrigger summary={summary} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-h-[min(28rem,var(--radix-dropdown-menu-content-available-height))] w-72 overflow-y-auto"
        ref={content}
        side="top"
      >
        {filtering ? (
          <FilterField
            inputRef={focusOnMount}
            onArrowDown={() => {
              content.current
                ?.querySelector<HTMLElement>(ITEM_SELECTOR)
                ?.focus();
            }}
            onEnter={() => {
              const pick = firstPick(shown);
              if (pick === undefined) return;
              onChange(pick);
              setOpen(false);
              setQuery("");
            }}
            onQueryChange={setQuery}
            query={query}
          />
        ) : null}
        {shown.length === 0 ? (
          <DropdownMenuLabel className={NOTE}>No match</DropdownMenuLabel>
        ) : (
          <Sections onChange={onChange} onSwitch={onSwitch} sections={shown} />
        )}
        {worktree === undefined ? null : (
          <WorktreeFields onChange={onChange} worktree={worktree} />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
