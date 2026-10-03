import {
  type CockpitState,
  OBSERVE_CAP,
  type PortfolioCut,
  type PortfolioIndex,
} from "@maiaos/client-core/cockpit";
import type { AppRoute } from "@maiaos/client-core/navigation";

import type { IconGlyph } from "../../../ui/atoms";

/** The scope a page shows: everything, or one Workspace. */
export type Scope =
  | { readonly kind: "all" }
  | { readonly kind: "workspace"; readonly workspaceId: string };

export type Destination = {
  readonly glyph: IconGlyph;
  readonly label: string;
  readonly route: AppRoute;
};

/** The quick navigation chips, in order. */
export const DESTINATIONS: readonly Destination[] = [
  { glyph: "house", label: "Home", route: { name: "home" } },
  {
    glyph: "circleAlert",
    label: "Needs attention",
    route: { name: "attention" },
  },
  { glyph: "list", label: "Sessions", route: { name: "sessions" } },
  { glyph: "server", label: "Nodes", route: { name: "nodes" } },
];

export const ALL_WORKSPACES = "All Workspaces";

export type ScopeChoice = {
  readonly glyph?: IconGlyph;
  readonly key: string;
  readonly label: string;
  readonly route: AppRoute;
};

/** The scope menu: all Workspaces first, then each Workspace by name. */
export const scopeChoices = (
  index?: PortfolioIndex,
): readonly ScopeChoice[] => [
  {
    glyph: "layers",
    key: "all",
    label: ALL_WORKSPACES,
    route: { name: "home" },
  },
  ...[...(index?.workspaces.values() ?? [])]
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .map((workspace): ScopeChoice => ({
      key: workspace.id,
      label: workspace.name,
      route: { name: "workspace", workspaceId: workspace.id },
    })),
];

/** The menu key of the scope a page shows. */
export const scopeKeyOf = (scope: Scope): string =>
  scope.kind === "all" ? "all" : scope.workspaceId;

const CUT_NAMES = {
  projects: "Projects",
  sessions: "Sessions",
  workspaces: "Workspaces",
} as const satisfies Record<PortfolioCut["kind"], string>;

const countLabel = (count: number) => count.toLocaleString("en-US");

const partialNotice = (reason: string) =>
  `Showing part of this Node: it has ${reason}. Some Sessions or states may be missing.`;

/**
 * The line a page shows when the lists hold part of the Node: a read limit
 * cut them short, a Project arrived during the read, or the Node capped its
 * runtime list. It names the limit when a single one explains the gap. Counts and rows
 * never read as complete then.
 */
export const coverageNotice = (
  state: Pick<CockpitState, "index" | "runtimeCoverage">,
): string | undefined => {
  const { coverage, cut } = state.index;
  if (cut !== undefined)
    return partialNotice(
      `more than ${countLabel(cut.limit)} ${CUT_NAMES[cut.kind]}`,
    );
  if (coverage === "truncated")
    return "Showing part of this Node. Some Sessions or states may be missing.";
  return state.runtimeCoverage === "partial"
    ? partialNotice(`${countLabel(OBSERVE_CAP)} or more running Sessions`)
    : undefined;
};

/** The line pages show while a Node filter narrows them to one Node. */
export const nodeFilterNotice = (
  filter: string,
  nodes: readonly { readonly hostLabel: string; readonly nodeId: string }[],
): string | undefined => {
  const node = nodes.find((candidate) => candidate.nodeId === filter);
  return node === undefined || nodes.length < 2
    ? undefined
    : `Showing ${node.hostLabel}. Choose All Nodes in Nodes to see every Node.`;
};

/** Pages that sit at the top of the app show the scope, not a back arrow. */
export const TOP_LEVEL: ReadonlySet<AppRoute["name"]> = new Set([
  "attention",
  "home",
  "nodes",
  "sessions",
  "workspace",
]);
