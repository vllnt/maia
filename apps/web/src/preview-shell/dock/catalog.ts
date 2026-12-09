import {
  ChartColumn,
  FileDiff,
  FolderTree,
  GitBranch,
  GitPullRequest,
  GitPullRequestArrow,
  Globe,
  House,
  Info,
  LayoutDashboard,
  ListChecks,
  type LucideIcon,
  ScrollText,
  Settings,
  SquareTerminal,
  Workflow,
} from "lucide-react";

import type { CheckStatus, PanelTools } from "./data";
import type { DockId, PaneKind } from "./layout";
import { checkSummaryOf, diffTotalsOf, overallOf } from "./panes";

/** The name and glyph of each pane, as its tab and the "+" menu show them. */
export const PANE_INFO: Readonly<
  Record<PaneKind, { readonly icon: LucideIcon; readonly label: string }>
> = {
  automation: { icon: Workflow, label: "Automation" },
  browser: { icon: Globe, label: "Browser" },
  changes: { icon: FileDiff, label: "Changes" },
  checks: { icon: ListChecks, label: "Checks" },
  files: { icon: FolderTree, label: "Files" },
  github: { icon: GitBranch, label: "GitHub" },
  home: { icon: House, label: "Home" },
  linkedPullRequests: {
    icon: GitPullRequestArrow,
    label: "Linked pull requests",
  },
  logs: { icon: ScrollText, label: "Logs" },
  page: { icon: LayoutDashboard, label: "Page" },
  pullRequest: { icon: GitPullRequest, label: "Pull request" },
  session: { icon: Info, label: "Session" },
  settings: { icon: Settings, label: "Settings" },
  terminal: { icon: SquareTerminal, label: "Terminal" },
  usage: { icon: ChartColumn, label: "Usage" },
};

export const DOCK_LABEL: Readonly<Record<DockId, string>> = {
  bottom: "Bottom panel",
  right: "Right panel",
};

/** The words of a "move" action: where the pane goes. */
export const MOVE_LABEL: Readonly<Record<DockId, string>> = {
  bottom: "Move to bottom",
  right: "Move to right",
};

/** The short status a tab carries beside its label, from the pane's data. */
export type TabStatus =
  | { readonly kind: "counts"; readonly minus: number; readonly plus: number }
  | { readonly kind: "dot"; readonly status: CheckStatus }
  | { readonly kind: "state"; readonly label: string };

const PR_STATE: Readonly<Record<string, string>> = {
  closed: "Closed",
  draft: "Draft",
  merged: "Merged",
  open: "Open",
};

/** Changes shows `+A −R`, Pull request its state, Checks the newest run's dot; other tabs show none. */
export const tabStatusOf = (
  pane: PaneKind,
  tools?: PanelTools,
): TabStatus | undefined => {
  if (tools === undefined) return undefined;
  if (pane === "changes" && tools.changes.length > 0) {
    const totals = diffTotalsOf(tools.changes);
    return { kind: "counts", minus: totals.deletions, plus: totals.insertions };
  }
  if (pane === "pullRequest" && tools.pullRequest !== undefined)
    return { kind: "state", label: PR_STATE[tools.pullRequest.state] ?? "" };
  const newest = tools.runs[0];
  if (pane === "checks" && newest !== undefined)
    return { kind: "dot", status: overallOf(checkSummaryOf(newest.jobs)) };
  return undefined;
};

/** The px a tab status adds to its tab, for the overflow estimate. */
export const statusWidthOf = (status?: TabStatus) => {
  if (status === undefined) return 0;
  if (status.kind === "dot") return 14;
  const text =
    status.kind === "counts"
      ? `+${String(status.plus)} -${String(status.minus)}`
      : status.label;
  return Math.ceil(8 + text.length * 6.6);
};
