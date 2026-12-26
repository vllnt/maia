import { webhookLoopback } from "../../../networking/webhook-loopback.mjs";
import { MS, p95Of } from "../../../runs/kpi-result.mjs";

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
