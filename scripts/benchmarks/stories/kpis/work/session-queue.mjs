import { MS, p95Of } from "../../../runs/kpi-result.mjs";
import { sessionQueue } from "../../../sessions/session-queue.mjs";

/** The session-queue story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [
    p95Of("session-queue", "wallSeconds", {
      series: "session-queue",
      toUnit: MS,
    }),
  ],
  measure: sessionQueue,
  runs: 1,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
