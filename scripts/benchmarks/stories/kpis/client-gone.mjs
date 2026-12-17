import { clientGone } from "../../client-gone.mjs";
import { MS, p95Of } from "../../kpi-result.mjs";
import { verifying } from "../../verified-story.mjs";

/** The client-gone story's KPI: its p95 wall time, judged by its own verifier. */
export const kpi = {
  budgets: [
    p95Of("client-gone", "wallSeconds", {
      series: "client-gone",
      toUnit: MS,
    }),
  ],
  measure: verifying("client-gone", clientGone),
  runs: 3,
  warmup: 0,
};

/** A canary run proves the story by default, three times. */
export const canary = ["--runs", "3"];
