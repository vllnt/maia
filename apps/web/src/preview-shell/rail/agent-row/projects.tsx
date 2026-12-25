"use client";

import { useState } from "react";

import { cn } from "@vllnt/ui";
import { Plus, Search } from "lucide-react";

import type { Project } from "../..";
import type { RailNav } from "../state";
import { useProjectExpansion } from "../state";
import {
  activeProjectIdOf,
  filterProjects,
  PROJECT_FILTER_FROM,
} from "../state";
import { CAPS, META } from "../state";

import { ProjectTree } from "./tree";

const NEW_BUTTON =
  "inline-flex h-6 w-6 items-center justify-center rounded-md text-[oklch(var(--shell-rail-text-dim))] outline-none hover:bg-[oklch(var(--shell-rail-row-hover))] hover:text-[oklch(var(--shell-rail-text))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] [@media(pointer:coarse)]:size-11";

/** PROJECTS, its count and the new-Project button (32 px, 44 px on touch; label at x 16). */
const ProjectsHeader = ({
  count,
  onNewProject,
}: {
  /** Absent: the Node's list did not load, so the count shows "—", never 0. */
  readonly count?: number;
  readonly onNewProject?: () => void;
}) => (
  <div className="flex h-[var(--shell-rail-head-h)] items-center [@media(pointer:coarse)]:h-11 pl-[var(--shell-rail-row-pad-l)] pr-[0.3125rem]">
    <h2 className={CAPS} id="rail-projects">
      Projects
    </h2>
    <span className={cn(CAPS, "ml-2 flex-1 tabular-nums")}>{count ?? "—"}</span>
    <button
      aria-label="New Project"
      className={NEW_BUTTON}
      onClick={onNewProject}
      type="button"
    >
      <Plus
        aria-hidden="true"
        className="h-[0.625rem] w-[0.625rem]"
        strokeWidth={1.75}
      />
    </button>
  </div>
);

/** The filter field a long Project list gets above its rows. */
const ProjectFilter = ({
  onChange,
  value,
}: {
  readonly onChange: (value: string) => void;
  readonly value: string;
}) => (
  <label className="mb-1 flex h-[var(--shell-rail-session-h)] items-center gap-x-[var(--shell-rail-icon-gap)] rounded-[var(--shell-rail-row-radius)] bg-[oklch(var(--shell-rail-row-hover))] pl-[var(--shell-rail-row-pad-l)] pr-[var(--shell-rail-row-pad-r)] focus-within:ring-2 focus-within:ring-[oklch(var(--shell-text-primary))]">
    <Search
      aria-hidden="true"
      className="h-3 w-3 shrink-0 text-[oklch(var(--shell-rail-text-dim))]"
      strokeWidth={1.75}
    />
    <span className="sr-only">Filter Projects</span>
    <input
      className="min-w-0 flex-1 bg-transparent text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))] outline-none placeholder:text-[oklch(var(--shell-rail-text-dim))]"
      onChange={(event) => {
        onChange(event.target.value);
      }}
      placeholder="Filter Projects"
      type="search"
      value={value}
    />
  </label>
);

/**
 * PROJECTS as a tree: one 33 px row per Project (avatar, name, the count of
 * Sessions that need the person or failed); a row opens the Project chat and
 * its chevron (or Right and Left) shows or hides its Agents. The active
 * Project starts open; the person's choices persist per browser. Past
 * twelve Projects a filter field narrows the list.
 */
export const ProjectList = ({
  nav,
  onNewProject,
  projects,
}: {
  readonly nav: RailNav;
  readonly onNewProject?: () => void;
  /** Absent: the Node's list did not load; the rail says so, never "0". */
  readonly projects?: readonly Project[];
}) => {
  const [query, setQuery] = useState("");
  const expansion = useProjectExpansion(activeProjectIdOf(nav.active));
  const shown = filterProjects(projects ?? [], query);
  return (
    <section aria-labelledby="rail-projects" className="mt-3">
      <ProjectsHeader
        {...(projects === undefined ? {} : { count: projects.length })}
        onNewProject={onNewProject}
      />
      {projects !== undefined && projects.length > PROJECT_FILTER_FROM ? (
        <ProjectFilter onChange={setQuery} value={query} />
      ) : null}
      <ProjectTree expansion={expansion} nav={nav} projects={shown} />
      {projects === undefined || shown.length === 0 ? (
        <p className={cn(META, "px-[var(--shell-rail-row-pad-l)] py-1")}>
          {projects === undefined
            ? "Couldn't load the Projects."
            : "No Project matches."}
        </p>
      ) : null}
    </section>
  );
};
