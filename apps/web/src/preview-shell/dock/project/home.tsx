import { cn } from "@vllnt/ui";
import type { ReactNode } from "react";

import { AgentsSection } from "./agents";
import { RoutinesSection } from "./routines";

import type { AgentView, HomeRoutines } from "..";

const NO_ROUTINES: HomeRoutines = { list: [] };

export type HomePaneProps = {
  /** The Chat link of an Agent row; without it the rows show no link. */
  readonly agentHref?: (id: string) => string;
  /** The Project's Agents, as the rail lists them under the Project; absent hides the section, as a page of no Project has none to list. */
  readonly agents?: readonly AgentView[];
  /** The goals line: the goals view's `ProjectGoalsLine` for the Project; absent hides it. */
  readonly goals?: ReactNode;
  /** The Project's Routines, every one of them: Home is where a Project's Routines live. */
  readonly routines?: HomeRoutines;
  /** The Project's Sessions: the panel builder's `SessionsPanel`, shown without its own header. */
  readonly sessions: ReactNode;
};

/**
 * The Project's Home in one scrolling column: its Sessions by group, then
 * its Agents and the Routines, then a line on its goals. Every part comes
 * from the frame's data, the same the rail reads.
 */
export const HomePane = ({
  agentHref,
  agents,
  goals,
  routines = NO_ROUTINES,
  sessions,
}: HomePaneProps) => (
  <div className="h-full min-h-0 overflow-y-auto overscroll-contain pb-3">
    {/* The tab names the pane, so the panel's own header steps aside, and the column scrolls as one. */}
    <div className="[&>section>div]:overflow-visible [&>section>header]:hidden [&>section]:h-auto">
      {sessions}
    </div>
    {agents === undefined ? null : (
      <AgentsSection agentHref={agentHref} agents={agents} />
    )}
    <RoutinesSection agents={agents ?? []} routines={routines} />
    {goals === undefined ? null : (
      <div
        className={cn(
          "mt-[var(--shell-thread-group-gap)] border-t border-[oklch(var(--shell-divider))] px-[var(--shell-thread-pad-x)] pt-1",
        )}
      >
        {goals}
      </div>
    )}
  </div>
);
