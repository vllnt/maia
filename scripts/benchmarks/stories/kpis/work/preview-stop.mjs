import { MS, p95Of } from "../../../runs/kpi-result.mjs";
import { previewStop } from "../../../sessions/preview-stop.mjs";

/** The preview-stop story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [
    p95Of("preview-stop", "wallSeconds", {
      series: "preview-stop",
      toUnit: MS,
    }),
  ],
  measure: previewStop,
  runs: 1,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
