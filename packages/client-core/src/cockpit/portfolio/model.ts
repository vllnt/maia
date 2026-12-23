import type { Session } from "@maiaos/sdk";

import type { NodeEntry } from "../../node-registry/index.js";

import type { AttentionReason } from "./attention.js";

/** A Workspace (portfolio container) and the Projects it groups. */
export type IndexedWorkspace = {
  readonly id: string;
  readonly name: string;
  readonly projectIds: readonly string[];
  readonly revision: string;
};

export type IndexedProject = {
  readonly id: string;
  readonly name: string;
  readonly revision: string;
  readonly workspaceIds: readonly string[];
};

/** A read limit the index reached, and its size, so a view can name it. */
export type PortfolioCut = {
  readonly kind: keyof PortfolioLimits;
  readonly limit: number;
};

/**
 * A bounded copy of one Node's portfolio. `truncated` means a limit cut a
 * page short: the views say so and never present the copy as complete.
 * Every Project belongs to one Workspace on the Node (D-012; migration 35
 * makes it required), so a Session outside the index means a cut read,
 * never a Project without a Workspace. `workspaceIds` stays a list so the
 * index never trusts that rule to hold.
 */
export type PortfolioIndex = {
  /** The Node's attention value of each Session that needs a person. */
  readonly attention: ReadonlyMap<string, AttentionReason>;
  readonly coverage: "complete" | "truncated";
  /** The first limit that cut the read, when one did. */
  readonly cut?: PortfolioCut;
  readonly nodeId: string;
  /** In a view over more than one Node: the Node each Project belongs to. */
  readonly projectNodes?: ReadonlyMap<string, NodeEntry>;
  readonly projects: ReadonlyMap<string, IndexedProject>;
  /** In a view over more than one Node: the Node each Session belongs to. */
  readonly sessionNodes?: ReadonlyMap<string, NodeEntry>;
  readonly sessions: ReadonlyMap<string, Session>;
  /**
   * In a view over more than one Node: the Project and Session IDs that more
   * than one Node's index holds. The view shows the first Node's record, but
   * no action may target them.
   */
  readonly shared?: {
    readonly projects: ReadonlySet<string>;
    readonly sessions: ReadonlySet<string>;
  };
  readonly workspaces: ReadonlyMap<string, IndexedWorkspace>;
};

export type PortfolioLimits = {
  readonly projects: number;
  readonly sessions: number;
  readonly workspaces: number;
};

/**
 * Hundreds of Workspaces read in full: one Workspace per Project
 * (migration 35) reads 1,000 of them in three index pages at most.
 */
export const DEFAULT_PORTFOLIO_LIMITS: PortfolioLimits = {
  projects: 2000,
  sessions: 4000,
  workspaces: 1000,
};

export const emptyPortfolioIndex = (nodeId: string): PortfolioIndex => ({
  attention: new Map(),
  coverage: "complete",
  nodeId,
  projects: new Map(),
  sessions: new Map(),
  workspaces: new Map(),
});
