"use client";

import { useState } from "react";

import {
  Button,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@vllnt/ui";
import { Check } from "lucide-react";

import type { SwitchTarget } from "../..";

import { OtherModelField, WorktreeFields } from "./fields";
import { FilterField } from "./filter-field";
import { ItemLabel } from "./item-label";
import type { PickerPanelProps } from "./menu";
import {
  FILTER_FROM,
  filterSections,
  firstPick,
  itemCount,
  type PickerItem,
  type PickerSection,
  switchOf,
} from "./rules";
import { PickerTrigger } from "./trigger";

const HEADING =
  "px-1 text-[length:var(--shell-fs-caps-rail)] font-[var(--shell-fw-semibold)] uppercase tracking-[var(--shell-caps-tracking)] text-muted-foreground";

const NOTE = "px-1 text-[length:var(--shell-fs-meta)] text-muted-foreground";

/**
 * The drawer snaps its box's bottom to the screen's, so the `mt-24` margin it
 * comes with would push the sheet 6rem below the screen and hide Done. The
 * sheet drops that margin, keeps 6rem free above it instead, and its list
 * scrolls between the header and Done.
 */
const SHEET = "mt-0 max-h-[calc(100dvh-6rem)]";

const ROW =
  "flex min-h-11 w-full items-center gap-x-2.5 rounded-md px-3 text-left text-[length:var(--shell-fs-body)] outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] disabled:opacity-60";

const Choice = ({
  item,
  onPress,
}: {
  readonly item: PickerItem;
  readonly onPress: () => void;
}) => (
  <button
    aria-pressed={item.checked}
    className={ROW}
    disabled={item.disabled}
    onClick={onPress}
    type="button"
  >
    <ItemLabel item={item} />
    {item.checked ? (
      <Check
        aria-hidden="true"
        className="ml-auto h-4 w-4 shrink-0"
        strokeWidth={1.5}
      />
    ) : null}
  </button>
);

const SectionList = ({
  onChange,
  onSwitch,
  section,
}: Pick<PickerPanelProps, "onChange" | "onSwitch"> & {
  readonly section: PickerSection;
}) => (
  <section aria-label={section.label} className="flex flex-col gap-y-0.5">
    <h3 className={HEADING}>{section.label}</h3>
    {section.note === undefined ? null : <p className={NOTE}>{section.note}</p>}
    {section.items.map((item) => (
      <Choice
        item={item}
        key={item.value}
        onPress={() => {
          onChange({ kind: section.id, value: item.value });
        }}
      />
    ))}
    {section.other === undefined ? null : (
      <OtherModelField onChange={onChange} other={section.other} />
    )}
    {onSwitch === undefined ||
    section.switches === undefined ||
    section.switches.items.length === 0 ? null : (
      <>
        <p className={`${NOTE} pt-2 font-[var(--shell-fw-medium)]`}>
          {section.switches.label}
        </p>
        {section.switches.items.map((item) => (
          <Choice
            item={item}
            key={item.value}
            onPress={() => {
              onSwitch(switchOf(section.id, item.value));
            }}
          />
        ))}
      </>
    )}
  </section>
);

const SheetHeader = () => (
  <DrawerHeader className="text-left">
    <DrawerTitle>What this Session runs on</DrawerTitle>
    <DrawerDescription className="sr-only">
      Choose the machine, executor, model, effort, permission and where it runs.
    </DrawerDescription>
  </DrawerHeader>
);

/**
 * The picker on a phone: the same sections in a bottom drawer. It stays open
 * while the person changes more than one value and closes with Done.
 */
export const PickerSheet = ({
  onChange,
  onSwitch,
  sections,
  summary,
  worktree,
}: PickerPanelProps) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const filtering = itemCount(sections) > FILTER_FROM;
  const shown = filtering ? filterSections(sections, query) : sections;
  return (
    <Drawer
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      open={open}
    >
      <DrawerTrigger asChild>
        <PickerTrigger summary={summary} />
      </DrawerTrigger>
      <DrawerContent className={SHEET}>
        <SheetHeader />
        {filtering ? (
          <div className="px-4">
            <FilterField
              onEnter={() => {
                const pick = firstPick(shown);
                if (pick !== undefined) onChange(pick);
              }}
              onQueryChange={setQuery}
              query={query}
            />
          </div>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col gap-y-4 overflow-y-auto px-4 pb-2">
          {shown.length === 0 ? <p className={NOTE}>No match</p> : null}
          {shown.map((section) => (
            <SectionList
              key={section.id}
              onChange={onChange}
              {...(onSwitch === undefined
                ? {}
                : {
                    onSwitch: (target: SwitchTarget) => {
                      setOpen(false);
                      onSwitch(target);
                    },
                  })}
              section={section}
            />
          ))}
          {worktree === undefined ? null : (
            <WorktreeFields onChange={onChange} worktree={worktree} />
          )}
        </div>
        <DrawerFooter>
          <DrawerClose asChild>
            <Button variant="outline">Done</Button>
          </DrawerClose>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
};
