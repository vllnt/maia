import type { NodeRouteError, RouteKind } from "@maiaos/client-core/cockpit";

const NOUN: Readonly<Record<RouteKind, string>> = {
  approval: "approval",
  command: "command",
  inbox: "inbox item",
  project: "Project",
  routine: "Routine",
  session: "Session",
  terminal: "terminal",
  turn: "turn",
  workspace: "Workspace",
};

/** Why an action has no Node, and what a person can do about it. */
export const routeRefusal = ({ kind, reason }: NodeRouteError) =>
  reason === "ambiguous"
    ? `Two Nodes use this ${NOUN[kind]} ID, so Maia can’t tell which one you mean. Choose a single Node in Nodes first.`
    : `This ${NOUN[kind]} isn’t on any Node shown here.`;
