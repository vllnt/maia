"use client";

import { useId } from "react";

import { cn } from "@vllnt/ui";
import { X } from "lucide-react";

import type { Member } from "../access";
import { Segmented } from "../report";

import type { AuditEvent } from "./model";
import {
  actionOptions,
  actorOptions,
  type Filters,
  type Option,
  projectOptions,
  rangeOf,
  RANGES,
} from "./view";

import { FOCUS, META_TEXT, MUTED, SELECT } from "..";

const FilterSelect = ({
  label,
  onChange,
  options,
  value,
}: {
  readonly label: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly Option[];
  readonly value: string;
}) => {
  const id = useId();
  return (
    <span className="inline-flex items-center gap-1">
      <label className="sr-only" htmlFor={id}>
        {label}
      </label>
      <select
        className={SELECT}
        id={id}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        value={value}
      >
        <option value="">{label}: any</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {label}: {option.label}
          </option>
        ))}
      </select>
      {value === "" ? null : (
        <button
          aria-label={`Clear the ${label.toLowerCase()} filter`}
          className={cn(
            "inline-flex size-6 items-center justify-center rounded-full hover:bg-[oklch(var(--shell-row-hover))]",
            MUTED,
            FOCUS,
          )}
          onClick={() => {
            onChange("");
          }}
          type="button"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      )}
    </span>
  );
};

/** The range and three filters of the log. A filter with a value shows a button to clear it. */
export const FilterBar = ({
  events,
  filters,
  members,
  onChange,
  projects,
}: {
  readonly events: readonly AuditEvent[];
  readonly filters: Filters;
  readonly members: readonly Member[];
  readonly onChange: (filters: Filters) => void;
  readonly projects: readonly { readonly id: string; readonly name: string }[];
}) => (
  <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Segmented
        label="Range"
        onChange={(value) => {
          onChange({ ...filters, range: rangeOf(value) });
        }}
        options={RANGES.map(({ id, label }) => ({ label, value: id }))}
        value={filters.range}
      />
      <p className={cn(META_TEXT, MUTED)}>Newest first</p>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <FilterSelect
        label="Actor"
        onChange={(actor) => {
          onChange({ ...filters, actor });
        }}
        options={actorOptions(events, members)}
        value={filters.actor}
      />
      <FilterSelect
        label="Action"
        onChange={(action) => {
          onChange({ ...filters, action });
        }}
        options={actionOptions(events)}
        value={filters.action}
      />
      <FilterSelect
        label="Project"
        onChange={(project) => {
          onChange({ ...filters, project });
        }}
        options={projectOptions(events, projects)}
        value={filters.project}
      />
    </div>
  </div>
);
