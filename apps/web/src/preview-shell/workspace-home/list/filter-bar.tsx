"use client";

import {
  cn,
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@vllnt/ui";
import { SlidersHorizontal } from "lucide-react";
import type { ReactNode } from "react";

import {
  type HomeFilters,
  isFiltered,
  NO_FILTERS,
  NO_PROJECT_KEY,
  toggled,
} from "./filters";
import { HOME_GROUPS, NO_PROJECT_NAME } from "./list";

const CHIP =
  "inline-flex h-6 shrink-0 items-center rounded-[var(--radius-control)] border px-2 text-[length:var(--shell-fs-meta)] outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] max-md:h-9 max-md:px-3";
const ON =
  "border-[oklch(var(--shell-text-primary))] bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))]";
const OFF =
  "border-[oklch(var(--shell-divider))] text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))]";
const LABEL =
  "shrink-0 text-[length:var(--shell-fs-caps-rail)] font-[var(--shell-fw-semibold)] uppercase tracking-[var(--shell-caps-tracking)] text-[oklch(var(--shell-text-secondary))]";

/** A Project the filter offers: its id (`NO_PROJECT_KEY` for none) and name. */
export type ProjectChoice = { readonly id: string; readonly name: string };

type ChoicesProps = {
  readonly filters: HomeFilters;
  readonly onChange: (filters: HomeFilters) => void;
  readonly projects: readonly ProjectChoice[];
};

/** One choice of a row: a pressed chip when on. */
export const Chip = ({
  label,
  on,
  onPress,
}: {
  readonly label: string;
  readonly on: boolean;
  readonly onPress: () => void;
}) => (
  <button
    aria-pressed={on}
    className={cn(CHIP, on ? ON : OFF)}
    onClick={onPress}
    type="button"
  >
    <span className="max-w-[10rem] truncate">{label}</span>
  </button>
);

/** One row of choices: a label and its chips, wrapping, never wider than the page. */
export const ChoiceRow = ({
  children,
  label,
}: {
  readonly children: ReactNode;
  readonly label: string;
}) => (
  <div
    aria-label={label}
    className="flex min-w-0 flex-wrap items-center gap-1.5"
    role="group"
  >
    <span className={LABEL}>{label}</span>
    {children}
  </div>
);

/** The filters themselves: mine, each status, each Project. */
const Choices = ({ filters, onChange, projects }: ChoicesProps) => (
  <>
    <ChoiceRow label="Show">
      <Chip
        label="Mine"
        on={filters.mine}
        onPress={() => {
          onChange({ ...filters, mine: !filters.mine });
        }}
      />
      {HOME_GROUPS.map(({ id, label }) => (
        <Chip
          key={id}
          label={label}
          on={filters.statuses.includes(id)}
          onPress={() => {
            onChange({ ...filters, statuses: toggled(filters.statuses, id) });
          }}
        />
      ))}
    </ChoiceRow>
    {projects.length < 2 ? null : (
      <ChoiceRow label="Project">
        {projects.map(({ id, name }) => (
          <Chip
            key={id}
            label={name}
            on={filters.projects.includes(id)}
            onPress={() => {
              onChange({ ...filters, projects: toggled(filters.projects, id) });
            }}
          />
        ))}
      </ChoiceRow>
    )}
    {isFiltered(filters) ? (
      <button
        className="shrink-0 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))] underline-offset-2 hover:underline"
        onClick={() => {
          onChange(NO_FILTERS);
        }}
        type="button"
      >
        Clear filters
      </button>
    ) : null}
  </>
);

/** The Projects a filter offers, with No Project when any Session sits in none. */
export const projectChoicesOf = (
  projects: readonly { readonly id: string; readonly name: string }[],
  hasLoose: boolean,
): readonly ProjectChoice[] => [
  ...projects.map(({ id, name }) => ({ id, name })),
  ...(hasLoose ? [{ id: NO_PROJECT_KEY, name: NO_PROJECT_NAME }] : []),
];

const countOf = (filters: HomeFilters) =>
  filters.projects.length + filters.statuses.length + (filters.mine ? 1 : 0);

/**
 * The filter bar: chips in a wrapping row from 768 px, a "Filters" button
 * that opens the same chips in a bottom sheet on a phone.
 */
export const FilterBar = (props: ChoicesProps) => {
  const count = countOf(props.filters);
  return (
    <>
      <div className="hidden min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 md:flex">
        <Choices {...props} />
      </div>
      <Drawer>
        <DrawerTrigger asChild>
          <button
            className={cn(CHIP, "gap-x-1.5 md:hidden", count > 0 ? ON : OFF)}
            type="button"
          >
            <SlidersHorizontal
              aria-hidden="true"
              className="size-3.5"
              strokeWidth={1.5}
            />
            {count > 0 ? `Filters · ${String(count)}` : "Filters"}
          </button>
        </DrawerTrigger>
        <DrawerContent className="font-[family-name:var(--shell-font-sans)]">
          <DrawerHeader>
            <DrawerTitle>Filter Sessions</DrawerTitle>
          </DrawerHeader>
          <div className="flex flex-col gap-y-4 px-4 pb-6">
            <Choices {...props} />
          </div>
        </DrawerContent>
      </Drawer>
    </>
  );
};
