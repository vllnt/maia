import { MS, p95Of } from "../../../runs/kpi-result.mjs";
import { boardTaskText } from "../../../sessions/board-task-text.mjs";

/** The board-task-text story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [
    p95Of("board-task-text", "wallSeconds", {
      series: "board-task-text",
      toUnit: MS,
    }),
  ],
  measure: boardTaskText,
  runs: 1,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
