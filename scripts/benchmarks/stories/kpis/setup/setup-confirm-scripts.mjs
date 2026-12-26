import { setupConfirmScripts } from "../../../onboarding/setup-confirm-scripts.mjs";
import { MS, p95Of } from "../../../runs/kpi-result.mjs";

/** The setup-confirm-scripts story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [
    p95Of("setup-confirm-scripts", "wallSeconds", {
      series: "setup-confirm-scripts",
      toUnit: MS,
    }),
  ],
  measure: setupConfirmScripts,
  runs: 1,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
