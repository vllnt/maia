import * as Data from "effect/Data";
import * as Result from "effect/Result";

import type { PortfolioIndex } from "../portfolio/index.js";

import { ALL_NODES } from "./combine.js";

/** What an action can target; a command ID names the receipt of one mutation. */
export type RouteKind =
  | "approval"
  | "command"
  | "inbox"
  | "project"
  | "routine"
  | "session"
  | "terminal"
  | "turn"
  | "workspace";

/**
 * Why no one Node can take an action: no Node holds the target, more than one
 * Node holds that ID and nothing says which one it names, or a Node that could
 * hold it did not answer. `nodes` names the holders or the Nodes that did not
 * answer, when the answers say.
 */
export class NodeRouteError extends Data.TaggedError("NodeRouteError")<{
  readonly id: string;
  readonly kind: RouteKind;
  readonly nodes?: readonly string[];
  readonly reason: "ambiguous" | "unavailable" | "unknown";
}> {}

const holders = (index: PortfolioIndex, kind: RouteKind) => {
  switch (kind) {
    case "project":
      return { nodes: index.projectNodes, shared: index.shared?.projects };
    case "session":
      return { nodes: index.sessionNodes, shared: index.shared?.sessions };
    case "approval":
    case "command":
    case "inbox":
    case "routine":
    case "terminal":
    case "turn":
    case "workspace":
      return {};
  }
};

/**
 * The one Node an action on a Project or Session goes to. A single Node's
 * index can lack a target its Node holds, such as a Session attention names or
 * a new one the index has not read yet: the action goes to that Node, and no
 * other Node is in the view to hold the ID too. In the combined view the first
 * holder takes it. Every routed action asks here and sends nothing on a
 * failure; a combined-view target that no Node holds, or that two Nodes'
 * indexes hold, is never guessed.
 */
export const nodeIdOf = (
  index: PortfolioIndex,
  kind: RouteKind,
  id: string,
): Result.Result<string, NodeRouteError> => {
  if (index.nodeId !== ALL_NODES) return Result.succeed(index.nodeId);
  const { nodes, shared } = holders(index, kind);
  const node = nodes?.get(id);
  if (node === undefined)
    return Result.fail(new NodeRouteError({ id, kind, reason: "unknown" }));
  if (shared?.has(id) === true)
    return Result.fail(new NodeRouteError({ id, kind, reason: "ambiguous" }));
  return Result.succeed(node.nodeId);
};

/** What one Node answered when asked whether it holds an ID. */
export type NodeHolding = {
  readonly node: string;
  readonly state: "absent" | "holds" | "unavailable";
};

/**
 * The one Node an action goes to once every Node answered: the same rule as
 * `nodeIdOf`, from each Node's own answer instead of an index, so it also
 * covers Routines and a target past an index's cut. Two holders are
 * ambiguous; a Node that could hold the ID and did not answer leaves it
 * unresolved, never absent; no holder is unknown.
 */
export const holderAmong = (
  kind: RouteKind,
  id: string,
  holdings: readonly NodeHolding[],
): Result.Result<string, NodeRouteError> => {
  const named = (state: NodeHolding["state"]) =>
    holdings
      .filter((holding) => holding.state === state)
      .map(({ node }) => node);
  const [holder, ...others] = named("holds");
  const silent = named("unavailable");
  if (holder !== undefined && others.length > 0)
    return Result.fail(
      new NodeRouteError({
        id,
        kind,
        nodes: [holder, ...others],
        reason: "ambiguous",
      }),
    );
  if (silent.length > 0)
    return Result.fail(
      new NodeRouteError({ id, kind, nodes: silent, reason: "unavailable" }),
    );
  return holder === undefined
    ? Result.fail(new NodeRouteError({ id, kind, reason: "unknown" }))
    : Result.succeed(holder);
};
