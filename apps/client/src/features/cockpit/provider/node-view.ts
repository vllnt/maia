import { useMemo } from "react";

import {
  ALL_NODES,
  type CockpitClient,
  type CockpitState,
  combineCockpits,
  emptyPortfolioIndex,
  nodeIdOf,
  NodeRouteError,
  type RouteKind,
} from "@maiaos/client-core/cockpit";
import type { NodeEntry } from "@maiaos/client-core/node-registry";
import { Result } from "effect";

import type { CreationTarget } from "../creation";

import type { NodeCockpit } from "./use-cockpit";

/** Where the shown view's actions go: each target's own Node. */
export type Routing = {
  readonly creationTargets: readonly [CreationTarget, ...CreationTarget[]];
  /** This computer's Node, which first-run setup configures. */
  readonly local: CockpitClient;
  /**
   * The Node that holds a Workspace, Project or Session, or why none may act
   * on it. Every routed action asks here and sends nothing on a failure.
   */
  readonly ownerOf: (
    kind: RouteKind,
    id: string,
  ) => Result.Result<NodeCockpit, NodeRouteError>;
};

type NodeViewInput = {
  readonly cockpits: readonly NodeCockpit[];
  readonly filter: string;
  readonly states: ReadonlyMap<string, CockpitState>;
};

/**
 * The state the panel shows: one Node's, or with more than one Node and no
 * filter, every Node's combined.
 */
const shownState = ({ cockpits, filter, states }: NodeViewInput) => {
  const parts = cockpits.flatMap(({ node }) => {
    const state = states.get(node.nodeId);
    return state === undefined ? [] : [{ node, state }];
  });
  if (cockpits.length > 1 && filter === ALL_NODES)
    return parts.length === 0 ? undefined : combineCockpits(parts);
  return states.get(
    filter === ALL_NODES ? (cockpits[0]?.node.nodeId ?? "") : filter,
  );
};

const creationTarget =
  (states: NodeViewInput["states"]) =>
  ({ client, node }: NodeCockpit): CreationTarget => ({
    client,
    index: states.get(node.nodeId)?.index ?? emptyPortfolioIndex(node.nodeId),
    node,
  });

/**
 * The owner whose Node holds a target in the shown view. One Node's view sends
 * every target to that Node. In the combined view, a target no Node holds or
 * that two Nodes hold has no owner, and nothing goes to the first Node in its
 * place.
 */
export const ownerOf =
  <TOwner extends { readonly node: NodeEntry }>(
    owners: readonly TOwner[],
    shown?: CockpitState,
  ) =>
  (kind: RouteKind, id: string): Result.Result<TOwner, NodeRouteError> =>
    Result.flatMap(
      nodeIdOf(shown?.index ?? emptyPortfolioIndex(ALL_NODES), kind, id),
      (nodeId) => {
        const owner = owners.find(
          (candidate) => candidate.node.nodeId === nodeId,
        );
        return owner === undefined
          ? Result.fail(new NodeRouteError({ id, kind, reason: "unknown" }))
          : Result.succeed(owner);
      },
    );

/** Each target goes to its own Node; New Session starts on the shown one. */
const routingFor = (
  { cockpits, filter, states }: NodeViewInput,
  shown?: CockpitState,
) => {
  const [first] = cockpits;
  if (first === undefined) return;
  const lead = cockpits.find(({ node }) => node.nodeId === filter) ?? first;
  const routing: Routing = {
    creationTargets: [
      creationTarget(states)(lead),
      ...cockpits
        .filter((candidate) => candidate !== lead)
        .map(creationTarget(states)),
    ],
    local: first.client,
    ownerOf: ownerOf(cockpits, shown),
  };
  return routing;
};

/**
 * What the cockpit shows for a Node filter and where its actions go: one
 * Node's state, or with more than one Node and no filter, every Node's
 * combined; each target's actions go to its own Node. Recomputed when an
 * input changes.
 */
export const useNodeView = ({ cockpits, filter, states }: NodeViewInput) =>
  useMemo(() => {
    // A Node that left the list (removed or no longer ready) falls back to all.
    const shown = cockpits.some(({ node }) => node.nodeId === filter)
      ? filter
      : ALL_NODES;
    const input = { cockpits, filter: shown, states };
    const state = shownState(input);
    return { filter: shown, routing: routingFor(input, state), state };
  }, [cockpits, filter, states]);
