import { MS, p95Of } from "../../../runs/kpi-result.mjs";
import { secretsEcho } from "../../../security/secrets.mjs";

/** The secrets-echo story's KPI: its p95 wall time judged by its budget. */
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

/** A canary run proves the story by default, once: it makes its own origins and certificate authority, on loopback alone. */
export const canary = ["--runs", "1"];
