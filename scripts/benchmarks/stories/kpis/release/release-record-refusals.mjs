import { MS, p95Of } from "../../../runs/kpi-result.mjs";
import { releaseRecordRefusals } from "../../../updates/release-record-refusals.mjs";

/**
 * The release-record-refusals story's KPI: its p95 wall time judged by its
 * budget. It exports no `canary` arguments: the story joins a canary run
 * with `--stories` until the default run's job has room for it.
 */
export const kpi = {
  budgets: [
    p95Of("release-record-refusals", "wallSeconds", {
      series: "release-record-refusals",
      toUnit: MS,
    }),
  ],
  measure: releaseRecordRefusals,
  runs: 1,
  warmup: 0,
};
