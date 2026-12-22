import type { RouteKind } from "@maiaos/client-core/cockpit";
import type { CoordinatorToolOperation } from "@maiaos/sdk";
import { Predicate } from "effect";

export type ToolKind = Exclude<RouteKind, "inbox" | "terminal">;

/**
 * How a tool reaches the Nodes: to the one Node that holds the exact IDs it
 * names; without them, every Node's list merges, or this machine's Node
 * answers alone.
 */
export type ToolRoute = {
  readonly held?: {
    readonly ids: (input: object) => unknown;
    readonly kind: ToolKind;
  };
  readonly merged?: true;
};

export const LOCAL: ToolRoute = {};

const held = (kind: ToolKind, field: string, merged?: true): ToolRoute => ({
  held: {
    ids: (input) =>
      Predicate.hasProperty(input, field) ? input[field] : undefined,
    kind,
  },
  ...(merged === undefined ? {} : { merged }),
});

/** A Maia Session's history routes; a vendor session's lives on this machine. */
const HISTORY: ToolRoute = {
  held: {
    ids: (input) =>
      Predicate.hasProperty(input, "target") &&
      Predicate.hasProperty(input.target, "sessionId") &&
      Predicate.hasProperty(input.target, "kind") &&
      input.target.kind === "session"
        ? input.target.sessionId
        : undefined,
    kind: "session",
  },
};

/**
 * Every coordinator tool's route (D-175). Node resources (connections, port
 * leases, vendor discovery, the Node's status and updater, containers) stay
 * on this machine's Node, and so does each family with an ID no route kind covers:
 * Agents and Run ledgers, whose show and task tools could not follow a
 * routed list or create. A create goes where the exact Workspace ID it
 * names lives, and stays here without one.
 */
export const TOOL_ROUTES: ReadonlyMap<CoordinatorToolOperation, ToolRoute> =
  new Map<CoordinatorToolOperation, ToolRoute>([
    ["agents.list", LOCAL],
    ["agents.show", LOCAL],
    ["approval.list", held("session", "sessionId", true)],
    ["approval.respond", held("approval", "approvalId")],
    ["approval.show", held("approval", "approvalId")],
    ["browser.act", held("session", "sessionId")],
    ["browser.close", held("session", "sessionId")],
    ["browser.navigate", held("session", "sessionId")],
    ["browser.open", held("session", "sessionId")],
    ["browser.preview.start", held("session", "sessionId")],
    ["browser.preview.stop", held("session", "sessionId")],
    ["browser.screenshot", held("session", "sessionId")],
    ["browser.snapshot", held("session", "sessionId")],
    ["connection.detect", LOCAL],
    ["connection.list", LOCAL],
    ["connection.models.list", LOCAL],
    ["connection.show", LOCAL],
    ["connection.usage.show", LOCAL],
    ["container.index.list", LOCAL],
    ["discovery.sessions.list", LOCAL],
    ["node.status", LOCAL],
    ["node.update.pause", LOCAL],
    ["node.update.resume", LOCAL],
    ["node.update.show", LOCAL],
    ["port.lease.acquire", LOCAL],
    ["port.lease.list", LOCAL],
    ["port.lease.release", LOCAL],
    ["port.lease.renew", LOCAL],
    ["project.guard.show", held("project", "projectId")],
    ["project.list", { merged: true }],
    ["project.show", held("project", "projectId")],
    ["receipt.get", held("command", "commandId")],
    ["reference.resolve", held("project", "projectId")],
    ["routine.list", held("project", "projectId", true)],
    ["routine.runs", held("routine", "routineId")],
    ["routine.show", held("routine", "routineId")],
    ["run.ledger.create", LOCAL],
    ["run.ledger.list", LOCAL],
    ["run.ledger.task.dispatch", LOCAL],
    ["run.ledger.task.list", LOCAL],
    ["run.ledger.task.settle", LOCAL],
    ["run.ledger.task.show", LOCAL],
    ["session.archive", held("session", "sessionId")],
    ["session.background.list", held("session", "sessionId")],
    ["session.command.list", held("session", "sessionId")],
    ["session.command.send", held("session", "sessionId")],
    ["session.create", held("workspace", "workspaceId")],
    ["session.diff", held("session", "sessionId")],
    ["session.events.list", held("session", "sessionId")],
    ["session.git.status", held("session", "sessionId")],
    ["session.history.read", HISTORY],
    ["session.list", held("project", "projectId", true)],
    ["session.observe", held("session", "sessionIds", true)],
    ["session.rename", held("session", "sessionId")],
    ["session.resume", held("session", "sessionId")],
    ["session.search", held("project", "projectId", true)],
    ["session.settings.set", held("session", "sessionId")],
    ["session.show", held("session", "sessionId")],
    ["session.start", held("session", "sessionId")],
    ["session.stop", held("session", "sessionId")],
    ["turn.cancel", held("turn", "turnId")],
    ["turn.interrupt", held("turn", "turnId")],
    ["turn.queue.list", held("session", "sessionId")],
    ["turn.queue.promote", held("turn", "turnId")],
    ["turn.send", held("session", "sessionId")],
    ["turn.show", held("turn", "turnId")],
    ["turn.wait", held("turn", "turnIds")],
    ["workspace.branches.list", held("workspace", "workspaceId")],
    ["workspace.code-host.show", held("workspace", "workspaceId")],
    ["workspace.list", held("project", "projectId")],
    ["workspace.show", held("workspace", "workspaceId")],
  ]);
