import type { Metric } from "effect";

import { MAX_ARRAY_ITEMS } from "./limits.js";

const histogramStateRecord = (state: Metric.HistogramState) =>
  new Map<string, unknown>([
    ["buckets", state.buckets.slice(0, MAX_ARRAY_ITEMS)],
    ["count", state.count],
    ["max", state.max],
    ["min", state.min],
    ["sum", state.sum],
  ]);

const summaryStateRecord = (state: Metric.SummaryState) =>
  new Map<string, unknown>([
    ["count", state.count],
    ["max", state.max],
    ["min", state.min],
    ["quantiles", state.quantiles.slice(0, MAX_ARRAY_ITEMS)],
    ["sum", state.sum],
  ]);

const metricStateRecord = (snapshot: Metric.Metric.Snapshot) => {
  switch (snapshot.type) {
    case "Counter":
      return new Map<string, unknown>([
        ["count", snapshot.state.count],
        ["incremental", snapshot.state.incremental],
      ]);
    case "Frequency":
      return new Map<string, unknown>([
        ["occurrences", snapshot.state.occurrences],
      ]);
    case "Gauge":
      return new Map<string, unknown>([["value", snapshot.state.value]]);
    case "Histogram":
      return histogramStateRecord(snapshot.state);
    case "Summary":
      return summaryStateRecord(snapshot.state);
  }
};

export const metricSnapshotRecord = (snapshot: Metric.Metric.Snapshot) =>
  new Map<string, unknown>([
    [
      "attributes",
      snapshot.attributes === undefined
        ? undefined
        : new Map(Object.entries(snapshot.attributes)),
    ],
    ["description", snapshot.description],
    ["id", snapshot.id],
    ["state", metricStateRecord(snapshot)],
    ["type", snapshot.type],
  ]);
