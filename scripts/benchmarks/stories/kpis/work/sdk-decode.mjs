import { sdkDecode } from "../../../networking/sdk-decode.mjs";
import { MS, p95Of } from "../../../runs/kpi-result.mjs";

/** The sdk-decode story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [
    p95Of("sdk-decode", "wallSeconds", { series: "sdk-decode", toUnit: MS }),
  ],
  measure: sdkDecode,
  runs: 1,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
