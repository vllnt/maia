import { confirmStaleExpired } from "../../confirm-stale-expired.mjs";
import { MS, p95Of } from "../../kpi-result.mjs";

/** The confirm-stale-expired story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [
    p95Of("confirm-stale-expired", "wallSeconds", {
      series: "confirm-stale-expired",
      toUnit: MS,
    }),
  ],
  measure: confirmStaleExpired,
  runs: 1,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
