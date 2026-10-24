import { Data, Result } from "effect";

import { ALL_NODES } from "./combine.js";
import type { PortfolioIndex } from "./portfolio-index.js";

/** What an action can target. */
export type RouteKind = "project" | "session";

/**
 * Why no one Node can take an action: the combined view holds no such target,
 * or more than one Node's index holds that ID and nothing says which one it
 * names.
 */
export class NodeRouteError extends Data.TaggedError("NodeRouteError")<{
  readonly id: string;
  readonly kind: RouteKind;
  readonly reason: "ambiguous" | "unknown";
}> {}

const holders = (index: PortfolioIndex, kind: RouteKind) => {
  switch (kind) {
    case "project":
      return { nodes: index.projectNodes, shared: index.shared?.projects };
    case "session":
      return { nodes: index.sessionNodes, shared: index.shared?.sessions };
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
