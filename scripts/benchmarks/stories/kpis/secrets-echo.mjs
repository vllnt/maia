import { MS, p95Of } from "../../kpi-result.mjs";
import { secretsEcho } from "../../secrets.mjs";

/**
 * The secrets-echo story's KPI: its p95 wall time judged by its budget.
 * It exports no `canary`: it needs an echo origin, so a canary run
 * proves it when a run names it with `--stories`.
 */
export const kpi = {
  budgets: [
    p95Of("secrets-echo", "wallSeconds", {
      series: "secrets-echo",
      toUnit: MS,
    }),
  ],
  measure: secretsEcho,
  runs: 3,
  warmup: 0,
};
