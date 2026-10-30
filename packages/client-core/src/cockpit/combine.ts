import type { RemoteNodeRecord } from "@maiaos/sdk";
import { Effect } from "effect";
import * as Result from "effect/Result";

import type { NodeEntry } from "../node-registry/index.js";

import {
  type AttentionReason,
  deriveAttention,
  type SessionRuntime,
} from "./attention.js";
import { type CockpitClient, type CockpitError, read } from "./client.js";
import type { CockpitState } from "./cockpit.js";
import type { PortfolioIndex } from "./portfolio-index.js";

/** One Node's cockpit state, as its own cockpit publishes it. */
export type NodeCockpitState = {
  readonly node: NodeEntry;
  readonly state: CockpitState;
};

/** A registered remote Node as the cockpit needs it. */
export type RemoteNodeSummary = Pick<
  RemoteNodeRecord,
  "host" | "launcherPath" | "name" | "profile" | "state"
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
        .map(({ host, launcherPath, name, profile, state }) => ({
          host,
          launcherPath,
          name,
          profile,
          state,
        })),
    ),
  );

/** The node ID of the combined view; no single Node answers for it. */
export const ALL_NODES = "all";

/**
 * The first Node keeps an ID with its record; the view drops a later copy and
 * lists the ID as `shared`, so no action targets it.
 */
const firstWins = <TValue>(
  parts: readonly NodeCockpitState[],
  recordsOf: (index: PortfolioIndex) => ReadonlyMap<string, TValue>,
) => {
  const held = parts.flatMap(({ node, state }) =>
    [...recordsOf(state.index)].map(([id, record]) => ({ id, node, record })),
  );
  const first = new Map(
    held.toReversed().map((holder) => [holder.id, holder] as const),
  );
  return {
    nodes: new Map(
      [...first.values()].map(({ id, node }) => [id, node] as const),
    ),
    records: new Map(
      [...first.values()].map(({ id, record }) => [id, record] as const),
    ),
    shared: new Set(
      held
        .filter((holder) => first.get(holder.id) !== holder)
        .map(({ id }) => id),
    ),
  };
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
  const sessions = firstWins(parts, (index) => index.sessions);
  const projects = firstWins(parts, (index) => index.projects);
  const workspaces = firstWins(parts, (index) => index.workspaces);
  const shared = { projects: projects.shared, sessions: sessions.shared };
  const cut = parts.find(({ state }) => state.index.cut !== undefined)?.state
    .index.cut;
  return {
    attention: ownAttention(parts, sessions.nodes),
    coverage:
      [...Object.values(shared), workspaces.shared].some(
        ({ size }) => size > 0,
      ) || parts.some(({ state }) => state.index.coverage === "truncated")
        ? "truncated"
        : "complete",
    ...(cut === undefined ? {} : { cut }),
    nodeId: ALL_NODES,
    projectNodes: projects.nodes,
    projects: projects.records,
    sessionNodes: sessions.nodes,
    sessions: sessions.records,
    shared,
    workspaces: workspaces.records,
  };
};

/**
 * One view over every Node's cockpit: their Workspaces, Projects and
 * Sessions side by side, each Project and Session labelled with its Node so
 * actions go back to that Node. IDs are random, so they do not collide in
 * practice; if one does, the first Node keeps it, the view reports itself
 * truncated instead of merging two records, and `nodeIdOf` refuses actions on
 * a Project or Session ID that two Nodes' indexes hold.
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

/** One Node's page of a list read, or why it gave none. */
export type NodePage<TItem, TError> = {
  readonly node: string;
  readonly page: Result.Result<
    { readonly items: readonly TItem[]; readonly nextCursor?: string },
    TError
  >;
};

/** Where a Node's next page starts, or why it gave none. */
export type PagedNode<TError> = {
  readonly error?: TError;
  readonly nextCursor?: string;
  readonly node: string;
};

const pagedNode = <TError>({
  node,
  page,
}: NodePage<unknown, TError>): PagedNode<TError> => {
  if (Result.isFailure(page)) return { error: page.failure, node };
  const { nextCursor } = page.success;
  return nextCursor === undefined ? { node } : { nextCursor, node };
};

/**
 * One list over every Node's page: each item labeled with its Node, and each
 * Node's next page or failure, so a Node that failed shows as its own error,
 * never as missing rows. Unlike `combineCockpits`, a list keeps an ID two
 * Nodes hold once per Node, so the collision shows.
 */
export const combinePages = <TItem extends object, TError>(
  pages: readonly NodePage<TItem, TError>[],
) => ({
  items: pages.flatMap(({ node, page }) =>
    Result.isSuccess(page)
      ? page.success.items.map((item) => ({ ...item, node }))
      : [],
  ),
  nodes: pages.map(pagedNode),
});
