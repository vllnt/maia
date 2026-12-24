import { MS, p95Of } from "../../../kpi-result.mjs";
import { webhookLoopback } from "../../../webhook-loopback.mjs";

/** The webhook-loopback story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [
    p95Of("webhook-loopback", "wallSeconds", {
      series: "webhook-loopback",
      toUnit: MS,
    }),
  ],
  measure: webhookLoopback,
  runs: 1,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
