import type { AttentionItem, PortfolioRow } from "@maiaos/client-core/cockpit";

export type BadgeTone = "danger" | "neutral" | "positive" | "warning";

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

/** The second row line: exact ID, Workspaces, executor and runtime health. */
export const rowDetail = (row: PortfolioRow): string =>
  [
    row.sessionId,
    ...row.workspaceNames,
    ...(row.executor === undefined ? [] : [row.executor]),
    ...(row.health === undefined ? [] : [row.health]),
  ].join(" · ");
