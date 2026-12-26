import { reachLoopbackOnly } from "../../../networking/reach-loopback-only.mjs";
import { MS, p95Of } from "../../../runs/kpi-result.mjs";

/** The listener story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [
    p95Of("reach-loopback-only", "wallSeconds", {
      series: "reach-loopback-only",
      toUnit: MS,
    }),
  ],
  measure: reachLoopbackOnly,
  runs: 1,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
