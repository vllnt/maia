import { pathOf } from "../../../frame";
import { countText, type SectionCounts } from "../..";

export type LinkSectionId = "agents" | "goals" | "inbox" | "routines";

export type LinkView = {
  /** The button's words. */
  readonly action: string;
  /** The Workspace's screen the section leads to. */
  readonly href: string;
  /** What the screen is for, in a sentence. */
  readonly lead: string;
  /** The count, from the list operation of the screen; absent when the screen counts nothing here. */
  readonly summary?: string;
};

const LEAD: Readonly<Record<LinkSectionId, string>> = {
  agents:
    "Agents are the people-like workers of the Workspace. Their screen lists them, shows what each one is doing and opens a chat.",
  goals:
    "The task board holds the Workspace's tasks by state, and each task's thread.",
  inbox:
    "The inbox holds what waits for you outside a Session: approvals, questions and results to read.",
  routines:
    "A Routine starts work on a schedule or when an event arrives. Its screen lists the Routines and their runs.",
};

const ACTION: Readonly<Record<LinkSectionId, string>> = {
  agents: "Open Agents",
  goals: "Open the task board",
  inbox: "Open the inbox",
  routines: "Open Routines",
};

/** What a count says when this page did not read the screen's list. */
const NOT_COUNTED = "Not counted on this page";

const summaryOf = (
  id: LinkSectionId,
  counts: SectionCounts,
): string | undefined => {
  if (id === "goals") return undefined;
  if (id === "agents")
    return counts.agents === undefined
      ? NOT_COUNTED
      : countText(counts.agents, "Agent", "Agents");
  if (id === "routines")
    return counts.routines === undefined
      ? NOT_COUNTED
      : countText(counts.routines, "Routine", "Routines");
  if (counts.inbox === undefined) return NOT_COUNTED;
  return counts.inbox === 0
    ? "Nothing waiting"
    : `${countText(counts.inbox, "item", "items")} waiting`;
};

/** A section that leads to a screen of the Workspace: its count and the way to it. */
export const linkView = (
  id: LinkSectionId,
  counts: SectionCounts,
  workspaceId: string,
): LinkView => {
  const summary = summaryOf(id, counts);
  return {
    action: ACTION[id],
    href: pathOf({ kind: id, workspaceId }),
    lead: LEAD[id],
    ...(summary === undefined ? {} : { summary }),
  };
};
