import { gatewayAccount } from "../../../providers/gateway-account.mjs";
import { MS, p95Of } from "../../../runs/kpi-result.mjs";

/** The gateway-account story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [
    p95Of("gateway-account", "wallSeconds", {
      series: "gateway-account",
      toUnit: MS,
    }),
  ],
  measure: gatewayAccount,
  runs: 1,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
