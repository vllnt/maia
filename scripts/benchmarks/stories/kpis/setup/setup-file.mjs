import { setupFile } from "../../../onboarding/setup-file.mjs";
import { MS, p95Of } from "../../../runs/kpi-result.mjs";

/** The setup-file story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [p95Of("setup-file", "wallSeconds", { series: "file", toUnit: MS })],
  measure: setupFile,
  runs: 3,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
