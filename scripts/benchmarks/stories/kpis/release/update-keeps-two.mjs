import { MS, p95Of } from "../../../runs/kpi-result.mjs";
import { updateKeepsTwo } from "../../../updates/update-keeps-two.mjs";

/** The update-keeps-two story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [
    p95Of("update-keeps-two", "wallSeconds", {
      series: "update-keeps-two",
      toUnit: MS,
    }),
  ],
  measure: updateKeepsTwo,
  runs: 1,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
