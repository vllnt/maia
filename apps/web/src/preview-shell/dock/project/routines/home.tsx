import type { ReactNode } from "react";

import type { AgentView, HomeRoutines } from "../..";
import { AgentsSection } from "../section";

import { RoutinesSection } from "./routines";

const NO_ROUTINES: HomeRoutines = { list: [] };

/** The Session list without its own header, as one column with what is around it. */
export const SESSION_LIST_INLINE =
  "[&>section>div]:overflow-visible [&>section>header]:hidden [&>section]:h-auto";

export type HomePaneProps = {
  /** The Project's Home with its page tabs, when the page is a Project's; absent shows the Sessions alone. */
  readonly content?: ReactNode;
  /** The Project's Sessions: the panel builder's `SessionsPanel`, shown without its own header. */
  readonly sessions: ReactNode;
};

export type AutomationPaneProps = {
  /** The Chat link of an Agent row; without it the rows show no link. */
  readonly agentHref?: (id: string) => string;
  /** The Project's Agents, as the rail lists them under the Project; absent hides the section, as a page of no Project has none to list. */
  readonly agents?: readonly AgentView[];
  /** The Project's Routines, every one of them: Automation is where a Project's Routines live. */
  readonly routines?: HomeRoutines;
};

/**
 * The Project's Automation in one scrolling column: its Agents, then its
 * Routines. Both come from the frame's data, the same the rail reads.
 */
export const AutomationPane = ({
  agentHref,
  agents,
  routines = NO_ROUTINES,
}: AutomationPaneProps) => (
  <div className="h-full min-h-0 overflow-y-auto overscroll-contain pb-3">
    {agents === undefined ? null : (
      <AgentsSection agentHref={agentHref} agents={agents} />
    )}
    <RoutinesSection agents={agents ?? []} routines={routines} />
  </div>
);

/**
 * The Project's Home: the frame's Home with its page tabs, or, outside a
 * Project, its Sessions by group in one scrolling column. Its Agents and
 * Routines sit on Automation. Every part comes from the frame's data, the
 * same the rail reads.
 */
export const HomePane = ({ content, sessions }: HomePaneProps) =>
  content ?? (
    <div className="h-full min-h-0 overflow-y-auto overscroll-contain pb-3">
      {/* The tab names the pane, so the panel's own header steps aside, and the column scrolls as one. */}
      <div className={SESSION_LIST_INLINE}>{sessions}</div>
    </div>
  );
