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

/** What a status reads from a row; runtime fields are absent elsewhere. */
type StatusRow = Pick<OverviewRow, "reason" | "state"> &
  Partial<Pick<OverviewRow, "health" | "turnRunning">>;

/**
 * A running Session whose live runtime is idle with no turn: its work
 * finished, as the Node's runtime observation says.
 */
const finishedTurn = (row: StatusRow): boolean =>
  row.state === "running" && row.health === "idle" && row.turnRunning === false;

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
export const rowGlyph = (row: StatusRow): IconGlyph => {
  if (row.reason !== undefined) return "circleAlert";
  if (finishedTurn(row)) return "clock";
  if (ACTIVE_STATES.has(row.state)) return "activity";
  if (row.state === "idle") return "clock";
  return row.state === "stopped" ? "circleCheck" : "circleAlert";
};

/**
 * An overview row's state word and tone: its attention reason, else its
 * state, where a running Session whose runtime reports no turn reads Idle.
 */
export const overviewStatus = (
  row: StatusRow,
): { readonly label: string; readonly tone: BadgeTone } => {
  if (row.reason !== undefined)
    return {
      label: attentionLabel(row.reason),
      tone: attentionTone(row.reason),
    };
  if (finishedTurn(row)) return { label: "Idle", tone: "neutral" };
  return { label: stateLabel(row.state), tone: stateTone(row.state) };
};

/** An overview row's accessible name, in the triage lists' wording. */
export const overviewLabel = (row: OverviewRow, selected: boolean): string =>
  `${overviewStatus(row).label}: ${row.projectName}, ${row.sessionId}${selected ? ", selected" : ""}`;

export const GROUP_TITLES: Readonly<Record<OverviewGroupId, string>> = {
  active: "Active",
  attention: "Needs attention",
  settled: "Idle",
};
