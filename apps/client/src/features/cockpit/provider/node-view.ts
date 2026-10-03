import { useMemo } from "react";

import {
  ALL_NODES,
  type Cockpit,
  type CockpitClient,
  type CockpitState,
  combineCockpits,
  emptyPortfolioIndex,
} from "@maiaos/client-core/cockpit";
import type { NodeEntry } from "@maiaos/client-core/node-registry";

import type { CreationTarget } from "../creation";

import type { NodeCockpit } from "./use-cockpit";

/** Where the shown view's actions go: each Session's own Node. */
export type Routing = {
  readonly attachFor: (sessionId: string) => NodeCockpit["attach"];
  readonly clientFor: (sessionId: string) => CockpitClient;
  readonly cockpitFor: (sessionId: string) => Cockpit;
  readonly creationTargets: readonly [CreationTarget, ...CreationTarget[]];
  /** This computer's Node, which first-run setup configures. */
  readonly local: CockpitClient;
  /** The Node that holds a Session. */
  readonly nodeOf: (sessionId: string) => NodeEntry;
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

/** The cockpit of the Node that holds a Session; the first Node otherwise. */
const ownerOf =
  (
    { cockpits, filter }: Omit<NodeViewInput, "states">,
    first: NodeCockpit,
    shown?: CockpitState,
  ) =>
  (sessionId: string): NodeCockpit => {
    const nodeId =
      filter === ALL_NODES
        ? shown?.index.sessionNodes?.get(sessionId)?.nodeId
        : filter;
    return (
      cockpits.find((candidate) => candidate.node.nodeId === nodeId) ?? first
    );
  };

/** Each Session goes to its own Node; New Session starts on the shown one. */
const routingFor = (
  { cockpits, filter, states }: NodeViewInput,
  shown?: CockpitState,
) => {
  const [first] = cockpits;
  if (first === undefined) return;
  const owner = ownerOf({ cockpits, filter }, first, shown);
  const lead = cockpits.find(({ node }) => node.nodeId === filter) ?? first;
  const routing: Routing = {
    attachFor: (sessionId) => owner(sessionId).attach,
    clientFor: (sessionId) => owner(sessionId).client,
    cockpitFor: (sessionId) => owner(sessionId).cockpit,
    creationTargets: [
      creationTarget(states)(lead),
      ...cockpits
        .filter((candidate) => candidate !== lead)
        .map(creationTarget(states)),
    ],
    local: first.client,
    nodeOf: (sessionId) => owner(sessionId).node,
  };
  return routing;
};

/**
 * What the cockpit shows for a Node filter and where its actions go: one
 * Node's state, or with more than one Node and no filter, every Node's
 * combined; each Session's actions go to its own Node. Recomputed when an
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
