import type { RemoteNodeRecord, Session } from "@maiaos/sdk";
import { Effect } from "effect";

import type { NodeEntry } from "../node-registry/index.js";

import {
  type AttentionReason,
  deriveAttention,
  type SessionRuntime,
} from "./attention.js";
import { type CockpitClient, type CockpitError, read } from "./client.js";
import type { CockpitState } from "./cockpit.js";
import type {
  IndexedProject,
  IndexedWorkspace,
  PortfolioIndex,
} from "./portfolio-index.js";

/** One Node's cockpit state, as its own cockpit publishes it. */
export type NodeCockpitState = {
  readonly node: NodeEntry;
  readonly state: CockpitState;
};

/** A registered remote Node as the cockpit needs it. */
export type RemoteNodeSummary = Pick<
  RemoteNodeRecord,
  "host" | "name" | "state"
>;

/**
 * The remote Nodes the local Node registered, removed ones left out. A Node
 * that is not `ready` stays listed so the view can say why nothing reaches it.
 */
export const readRemoteNodes = (
  client: Pick<CockpitClient, "listRemoteNodes">,
): Effect.Effect<readonly RemoteNodeSummary[], CockpitError> =>
  read("node.remote.list", (options) =>
    client.listRemoteNodes({}, options),
  ).pipe(
    Effect.map((result) =>
      result.nodes
        .filter((node) => node.state !== "removed")
        .map(({ host, name, state }) => ({ host, name, state })),
    ),
  );

/** The node ID of the combined view; no single Node answers for it. */
export const ALL_NODES = "all";

type Keyed<TValue> = readonly (readonly [string, TValue])[];

/** The first Node keeps an ID; the view drops and reports a later copy. */
const firstWins = <TValue>(
  lists: readonly Keyed<TValue>[],
): { readonly collided: boolean; readonly map: Map<string, TValue> } => {
  const entries = lists.flat();
  const map = new Map(entries.toReversed());
  return { collided: map.size < entries.length, map };
};

const combinedStatus = (
  parts: readonly NodeCockpitState[],
): Pick<CockpitState, "error" | "status"> => {
  if (parts.some(({ state }) => state.status === "ready"))
    return { status: "ready" };
  const failed = parts.find(({ state }) => state.status === "error");
  if (
    failed === undefined ||
    parts.some(({ state }) => state.status === "loading")
  )
    return { status: "loading" };
  return {
    ...(failed.state.error === undefined ? {} : { error: failed.state.error }),
    status: "error",
  };
};

/** The Node each Session belongs to; the first Node keeps a shared ID. */
const nodeOfEachSession = (parts: readonly NodeCockpitState[]) =>
  firstWins<NodeEntry>(
    parts.map(({ node, state }) =>
      [...state.index.sessions.keys()].map((id) => [id, node] as const),
    ),
  ).map;

/** Each Node's own attention values, for the Sessions it keeps. */
const ownAttention = (
  parts: readonly NodeCockpitState[],
  sessionNodes: ReadonlyMap<string, NodeEntry>,
) =>
  new Map<string, AttentionReason>(
    parts.flatMap(({ node, state }) =>
      [...state.index.attention].filter(
        ([id]) => sessionNodes.get(id) === node,
      ),
    ),
  );

/** Every Node's records side by side, each Session tagged with its Node. */
const combineIndexes = (parts: readonly NodeCockpitState[]): PortfolioIndex => {
  const sessions = firstWins<Session>(
    parts.map(({ state }) => [...state.index.sessions]),
  );
  const projects = firstWins<IndexedProject>(
    parts.map(({ state }) => [...state.index.projects]),
  );
  const workspaces = firstWins<IndexedWorkspace>(
    parts.map(({ state }) => [...state.index.workspaces]),
  );
  const collided =
    sessions.collided || projects.collided || workspaces.collided;
  const sessionNodes = nodeOfEachSession(parts);
  const cut = parts.find(({ state }) => state.index.cut !== undefined)?.state
    .index.cut;
  return {
    attention: ownAttention(parts, sessionNodes),
    coverage:
      collided ||
      parts.some(({ state }) => state.index.coverage === "truncated")
        ? "truncated"
        : "complete",
    ...(cut === undefined ? {} : { cut }),
    nodeId: ALL_NODES,
    projects: projects.map,
    sessionNodes,
    sessions: sessions.map,
    workspaces: workspaces.map,
  };
};

/**
 * One view over every Node's cockpit: their Workspaces, Projects and
 * Sessions side by side, each Session labelled with its Node so actions go
 * back to that Node. Node IDs are random, so they do not collide in
 * practice; if one does, the first Node keeps it and the view reports
 * itself truncated instead of merging two records.
 */
export const combineCockpits = (
  parts: readonly NodeCockpitState[],
): CockpitState => {
  const index = combineIndexes(parts);
  const runtimes = new Map<string, SessionRuntime>(
    parts.flatMap(({ node, state }) =>
      [...state.runtimes].filter(
        ([id]) => index.sessionNodes?.get(id) === node,
      ),
    ),
  );
  return {
    ...combinedStatus(parts),
    attention: deriveAttention(index.sessions.values(), index.attention),
    index,
    partial: parts.some(({ state }) => state.partial),
    runtimeCoverage: parts.some(
      ({ state }) => state.runtimeCoverage === "partial",
    )
      ? "partial"
      : "complete",
    runtimes,
    stale: parts.some(({ state }) => state.stale),
    version: parts.reduce((total, { state }) => total + state.version, 0),
  };
};
