import { MS, p95Of } from "../../../runs/kpi-result.mjs";
import { teamRoles } from "../../../trust/team-roles.mjs";

/** The team-roles story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [p95Of("team-roles", "wallSeconds", { series: "team", toUnit: MS })],
  measure: teamRoles,
  runs: 3,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
