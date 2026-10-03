import {
  type AttentionItem,
  finishedTurn,
  type OverviewGroupId,
  type OverviewRow,
  type PortfolioRow,
  sessionStateLabel,
  type SessionStatusInput,
  sessionStatusLabel,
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
  sessionStateLabel(state);

const ACTIVE_STATES: ReadonlySet<string> = new Set([
  "running",
  "starting",
  "stopping",
]);

/**
 * A row's leading glyph, which repeats its status text: alert for what
 * needs a person, activity for what moves, a clock for what waits and a
 * check for what stopped.
 */
export const rowGlyph = (row: SessionStatusInput): IconGlyph => {
  if (row.reason !== undefined) return "circleAlert";
  if (finishedTurn(row)) return "clock";
  if (ACTIVE_STATES.has(row.state)) return "activity";
  if (row.state === "idle") return "clock";
  return row.state === "stopped" ? "circleCheck" : "circleAlert";
};

/**
 * An overview row's status word, which the launcher shares, and its tone.
 */
export const overviewStatus = (
  row: SessionStatusInput,
): { readonly label: string; readonly tone: BadgeTone } => {
  const label = sessionStatusLabel(row);
  if (row.reason !== undefined)
    return { label, tone: attentionTone(row.reason) };
  if (finishedTurn(row)) return { label, tone: "neutral" };
  return { label, tone: stateTone(row.state) };
};

/** Names the Session's Node in a view over more than one Node. */
export const onNode = (node?: string): string =>
  node === undefined ? "" : `, on ${node}`;

/** An overview row's accessible name, in the triage lists' wording. */
export const overviewLabel = (row: OverviewRow, selected: boolean): string =>
  `${overviewStatus(row).label}: ${row.projectName}, ${row.sessionId}${onNode(row.node)}${selected ? ", selected" : ""}`;

export const GROUP_TITLES: Readonly<Record<OverviewGroupId, string>> = {
  active: "Active",
  attention: "Needs attention",
  settled: "Idle",
};
