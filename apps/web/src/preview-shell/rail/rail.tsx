"use client";

import { cn } from "@vllnt/ui";
import { Settings } from "lucide-react";
import type { ReactNode } from "react";

import { OrgNav, type OrgSection } from "./agent-row";
import { ProjectList } from "./agent-row";
import { RailSearch } from "./agent-row";
import { RailItem, type RailNav } from "./state";
import { ICON, ICON_SLOT, LABEL, ROW_TALL, TEXT_RAIL } from "./state";

import type { AgentRow, PreviewData, Project, RoutineRow } from "..";

export type RailProps = RailNav & {
  /** The Workspace's Agents, for the Agents row's counts. */
  readonly agents?: readonly AgentRow[];
  /** The Workspace's default Agent: the Assistant row. */
  readonly assistant?: AgentRow;
  /** The machines' health, directly above Settings on every width. */
  readonly health?: ReactNode;
  /** True on macOS and iOS: the search hint reads `⌘K`, otherwise `Ctrl K`. */
  readonly isMac?: boolean;
  /** The lists the Node holds more of than the page read: their rows count "1000+", never a capped number. */
  readonly more?: PreviewData["more"];
  readonly onNewProject?: () => void;
  /** The search field at the top opens the launcher; absent hides the field, for a frame with no launcher. */
  readonly onSearch?: () => void;
  /** The organisation rows to show after New Session, in order; absent shows them all. */
  readonly orgSections?: readonly OrgSection[];
  /** Absent: the Node's list did not load, and the rail says so. */
  readonly projects?: readonly Project[];
  /** The Workspace's Routines, for the Routines row's count. */
  readonly routines?: readonly RoutineRow[];
  /** What a person placed in the rail: above the Projects (`top`) and above Settings (`foot`). */
  readonly widgets?: { readonly foot?: ReactNode; readonly top?: ReactNode };
};

/**
 * The rail's foot, anchored to its bottom: Settings (33 px, 10 px above the
 * rail bottom). Usage lives in the top bar's ring alone.
 */
const RailFoot = ({ nav }: { readonly nav: RailNav }) => (
  <div className="flex shrink-0 flex-col gap-y-[var(--shell-rail-foot-gap)] pb-[var(--shell-rail-foot-gap)] pt-2">
    <RailItem className={ROW_TALL} nav={nav} target={{ kind: "settings" }}>
      <span className={cn(ICON_SLOT, "justify-start", TEXT_RAIL)}>
        <Settings aria-hidden="true" className={ICON} strokeWidth={1.5} />
      </span>
      <span className={cn(LABEL, TEXT_RAIL)}>Settings</span>
    </RailItem>
  </div>
);

/**
 * The left rail, organisation level: the search field; Assistant, Tasks,
 * Agents and Routines; PROJECTS, one row per Project; Settings. Usage
 * shows in the top bar's ring. The Workspace switcher lives in the top bar. It renders and holds
 * no state: the frame says which page is active (from the URL) and where each
 * row leads (`hrefOf`, else `onNavigate`).
 * Tab reaches every row, the arrows walk them, Enter opens one.
 */
export const Rail = ({
  active,
  agents,
  assistant,
  health,
  hrefOf,
  isMac = false,
  more,
  onNavigate,
  onNewProject,
  onSearch,
  orgSections,
  projects,
  routines,
  widgets,
}: RailProps) => {
  const nav: RailNav = { active, hrefOf, onNavigate };
  return (
    <nav
      aria-label="Workspace"
      className="flex h-full min-h-0 flex-col bg-[oklch(var(--shell-rail-bg))] px-[var(--shell-rail-pad-x)] font-[family-name:var(--shell-font-sans)]"
    >
      <div className="shrink-0 pt-1.5">
        {onSearch === undefined ? null : (
          <RailSearch isMac={isMac} onSearch={onSearch} />
        )}
      </div>
      <div className="mt-1 min-h-0 flex-1 overflow-y-auto">
        <OrgNav
          agents={agents}
          assistant={assistant}
          {...(more === undefined ? {} : { more })}
          nav={nav}
          routines={routines}
          sections={orgSections}
        />
        {widgets?.top}
        <ProjectList
          nav={nav}
          onNewProject={onNewProject}
          {...(projects === undefined ? {} : { projects })}
        />
      </div>
      {widgets?.foot}
      {health}
      <RailFoot nav={nav} />
    </nav>
  );
};
