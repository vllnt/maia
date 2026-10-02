import type {
  AttentionItem,
  OverviewGroupId,
  PortfolioRow,
} from "@maiaos/client-core/cockpit";

import type { BadgeTone, IconGlyph } from "../../../ui/atoms";

export const attentionTone = (reason: AttentionItem["reason"]): BadgeTone =>
  reason === "failed" ? "danger" : "warning";

export const stateTone = (state: PortfolioRow["state"]): BadgeTone => {
  if (state === "failed") return "danger";
  if (state === "running") return "positive";
  if (
    state === "waiting-approval" ||
    state === "interrupted" ||
    state === "recovering"
  )
    return "warning";
  return "neutral";
};

/** The Node-reported state as a word; the state code stays the source. */
export const stateLabel = (state: PortfolioRow["state"]): string => {
  if (state === "waiting-approval") return "Needs approval";
  return `${state.charAt(0).toUpperCase()}${state.slice(1)}`;
};

/** The row's leading glyph repeats its state's text, never replaces it. */
export const stateGlyph = (state: PortfolioRow["state"]): IconGlyph => {
  if (state === "running" || state === "starting" || state === "stopping")
    return "activity";
  if (state === "idle") return "clock";
  if (state === "stopped") return "circleStop";
  return "circleAlert";
};

export const GROUP_TITLES: Readonly<Record<OverviewGroupId, string>> = {
  active: "Active & queued",
  attention: "Needs attention",
  settled: "Idle & stopped",
};

/** The second row line: exact ID, Workspaces, executor and runtime health. */
export const rowDetail = (row: PortfolioRow): string =>
  [
    row.sessionId,
    ...row.workspaceNames,
    ...(row.executor === undefined ? [] : [row.executor]),
    ...(row.health === undefined ? [] : [row.health]),
  ].join(" · ");
