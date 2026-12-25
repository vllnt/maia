"use client";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { ChevronDown, Plus } from "lucide-react";
import type { ReactNode } from "react";

import type { AgentScopeFilter } from "../model";
import { BUTTON, CAPS, PRIMARY } from "../model";

export type ProjectName = { readonly id: string; readonly name: string };

const CHIPS: readonly (readonly [AgentScopeFilter, string])[] = [
  ["all", "All"],
  ["workspace", "Workspace"],
  ["project", "Project"],
];

export const ScopeChips = ({
  counts,
  onChange,
  value,
}: {
  readonly counts: Readonly<Record<AgentScopeFilter, number>>;
  readonly onChange: (value: AgentScopeFilter) => void;
  readonly value: AgentScopeFilter;
}) => (
  <div aria-label="Scope" className="flex gap-1" role="radiogroup">
    {CHIPS.map(([id, label]) => (
      <button
        aria-checked={value === id}
        className={cn(
          BUTTON,
          "h-7 border-transparent text-[oklch(var(--shell-text-secondary))]",
          value === id &&
            "border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-bubble-bg))] text-[oklch(var(--shell-text-primary))]",
        )}
        key={id}
        onClick={() => {
          onChange(id);
        }}
        role="radio"
        type="button"
      >
        {label}
        <span className="tabular-nums text-[oklch(var(--shell-text-muted))]">
          {counts[id]}
        </span>
      </button>
    ))}
  </div>
);

export const AgentsHeader = ({
  headerStart,
  onNew,
}: {
  readonly headerStart?: ReactNode;
  readonly onNew: () => void;
}) => (
  <header className="flex h-[var(--shell-header-h)] shrink-0 items-center gap-x-2 border-b border-[oklch(var(--shell-divider))] px-3 md:px-[var(--shell-thread-pad-x)]">
    {headerStart}
    <h1
      className="flex-1 text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]"
      id="agents-title"
    >
      Agents
    </h1>
    <button className={PRIMARY} onClick={onNew} type="button">
      <Plus aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
      New Agent
    </button>
  </header>
);

/**
 * The column names over the rows, each shown at the width its column
 * appears, so "Never" reads as the last run. Screen readers get each
 * cell's own words instead.
 */
export const ColumnLabels = () => (
  <div
    aria-hidden="true"
    className={cn(
      CAPS,
      "flex items-center gap-x-[var(--shell-thread-col-gap)] px-[var(--shell-thread-row-pad-x)] pb-1 pt-3",
    )}
  >
    <span className="w-[var(--shell-thread-dot)] shrink-0" />
    <span className="w-[var(--shell-rail-project-icon)] shrink-0" />
    <span className="min-w-[8rem] flex-1">Agent</span>
    <span className="hidden w-28 shrink-0 [@container(min-width:30rem)]:block">
      Scope
    </span>
    <span className="hidden w-24 shrink-0 [@container(min-width:38rem)]:block">
      State
    </span>
    <span className="hidden w-40 shrink-0 [@container(min-width:52rem)]:block">
      Runs on
    </span>
    <span className="hidden w-16 shrink-0 text-right [@container(min-width:44rem)]:block">
      Last run
    </span>
    <span className="w-7 shrink-0 [@media(pointer:coarse)]:w-11" />
  </div>
);

export const ProjectFilter = ({
  onChange,
  projects,
  value,
}: {
  readonly onChange: (projectId?: string) => void;
  readonly projects: readonly ProjectName[];
  readonly value?: string;
}) => (
  <DropdownMenu>
    {/* A filter beside the tabs, not a fourth tab: it names what it filters and opens a list. */}
    <DropdownMenuTrigger className={cn(BUTTON, "ml-auto")}>
      <span className="text-[oklch(var(--shell-text-secondary))]">
        Project:
      </span>
      {projects.find(({ id }) => id === value)?.name ?? "Any"}
      <ChevronDown
        aria-hidden="true"
        className="h-3.5 w-3.5"
        strokeWidth={1.5}
      />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start">
      <DropdownMenuItem
        onSelect={() => {
          onChange();
        }}
      >
        Any Project
      </DropdownMenuItem>
      {projects.map((project) => (
        <DropdownMenuItem
          key={project.id}
          onSelect={() => {
            onChange(project.id);
          }}
        >
          {project.name}
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);
