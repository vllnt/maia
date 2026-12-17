import { MS, p95Of } from "../../kpi-result.mjs";
import { updatePolicy } from "../../update-policy.mjs";

/** The update-policy story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [
    p95Of("update-policy", "wallSeconds", {
      series: "update-policy",
      toUnit: MS,
    }),
  ],
  measure: updatePolicy,
  runs: 1,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
