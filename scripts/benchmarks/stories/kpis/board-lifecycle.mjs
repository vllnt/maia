import { boardLifecycle } from "../../board-lifecycle.mjs";
import { MS, p95Of } from "../../kpi-result.mjs";

/** The board-lifecycle story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [
    p95Of("board-lifecycle", "wallSeconds", {
      series: "board-lifecycle",
      toUnit: MS,
    }),
  ],
  measure: boardLifecycle,
  runs: 1,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
