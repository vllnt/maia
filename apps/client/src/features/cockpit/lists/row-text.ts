import {
  type AttentionItem,
  attentionLabel,
  type OverviewGroupId,
  type OverviewRow,
  type PortfolioRow,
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

/** A state code as a phrase: `outcome-unknown` is "Outcome unknown". */
export const codeLabel = (code: string): string =>
  `${code.charAt(0).toUpperCase()}${code.slice(1).replaceAll("-", " ")}`;

/** The Node-reported state as a word; the state code stays the source. */
export const stateLabel = (state: PortfolioRow["state"]): string =>
  state === "waiting-approval" ? "Needs approval" : codeLabel(state);

/** The row's leading glyph repeats its state's text, never replaces it. */
export const stateGlyph = (state: PortfolioRow["state"]): IconGlyph => {
  if (state === "running" || state === "starting" || state === "stopping")
    return "activity";
  if (state === "idle") return "clock";
  if (state === "stopped") return "circleStop";
  return "circleAlert";
};

/** An overview row's state word and tone: its attention reason, else its state. */
export const overviewStatus = (
  row: OverviewRow,
): { readonly label: string; readonly tone: BadgeTone } =>
  row.reason === undefined
    ? { label: stateLabel(row.state), tone: stateTone(row.state) }
    : { label: attentionLabel(row.reason), tone: attentionTone(row.reason) };

/** An overview row's accessible name, in the triage lists' wording. */
export const overviewLabel = (row: OverviewRow, selected: boolean): string =>
  `${row.reason === undefined ? row.state : attentionLabel(row.reason)}: ${row.projectName}, ${row.sessionId}${selected ? ", selected" : ""}`;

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
