import { MS, p95Of } from "../../../runs/kpi-result.mjs";
import { updaterState } from "../../../updates/updater-state.mjs";

/** The updater-state story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [
    p95Of("updater-state", "wallSeconds", {
      series: "updater-state",
      toUnit: MS,
    }),
  ],
  measure: updaterState,
  runs: 1,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
