import { codexVersion } from "../../../providers/codex-version.mjs";
import { MS, p95Of } from "../../../runs/kpi-result.mjs";

/** The codex-version story's KPI: its p95 wall time judged by its budget. */
export const kpi = {
  budgets: [
    p95Of("codex-version", "wallSeconds", {
      series: "codex-version",
      toUnit: MS,
    }),
  ],
  measure: codexVersion,
  runs: 1,
  warmup: 0,
};

/** A canary run proves the story by default, once. */
export const canary = ["--runs", "1"];
