import {
  type AttentionItem,
  attentionLabel,
  type OverviewGroupId,
  type OverviewRow,
  type PortfolioRow,
} from "@maiaos/client-core/cockpit";

import type { BadgeTone } from "../../../ui/atoms";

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

/** An overview row's state word and tone: its attention reason, else its state. */
export const overviewStatus = (
  row: Pick<OverviewRow, "reason" | "state">,
): { readonly label: string; readonly tone: BadgeTone } =>
  row.reason === undefined
    ? { label: stateLabel(row.state), tone: stateTone(row.state) }
    : { label: attentionLabel(row.reason), tone: attentionTone(row.reason) };

/** An overview row's accessible name, in the triage lists' wording. */
export const overviewLabel = (row: OverviewRow, selected: boolean): string =>
  `${overviewStatus(row).label}: ${row.projectName}, ${row.sessionId}${selected ? ", selected" : ""}`;

export const GROUP_TITLES: Readonly<Record<OverviewGroupId, string>> = {
  active: "Active",
  attention: "Needs attention",
  settled: "Idle",
};
