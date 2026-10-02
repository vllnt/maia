import { Effect, Metric } from "effect";

import type {
  ProcessTerminationReason,
  ResourceUnavailableReason,
} from "../contract/index.js";

const terminationReasons = [
  "cpu_time_limit",
  "host_failure",
  "leader_exited",
  "manager_scope_closed",
  "manual",
  "memory_limit",
  "process_count_limit",
  "sampling_unavailable",
  "wall_time_limit",
] as const satisfies readonly ProcessTerminationReason[];

const samplerFailureReasons = [
  "cleanup_unknown",
  "host_data_invalid",
  "host_data_limit",
  "not_exposed",
  "not_sampled_yet",
  "permission_denied",
  "platform_unsupported",
  "process_churn",
  "process_exited_before_sample",
  "sampler_deadline",
  "sampler_handle_close_failed",
  "sampler_output_invalid",
  "sampler_output_limit",
] as const satisfies readonly ResourceUnavailableReason[];

type ProcessOutcome =
  | "cleanup_unknown"
  | "registered"
  | "spawn_unavailable:consumer_not_source_enabled"
  | "spawn_unavailable:native_host"
  | `sampler_failed:${ResourceUnavailableReason}`
  | `terminated:${ProcessTerminationReason}`;

const terminationOutcomes = terminationReasons.map(
  (reason): `terminated:${ProcessTerminationReason}` => `terminated:${reason}`,
);

const samplerFailureOutcomes = samplerFailureReasons.map(
  (reason): `sampler_failed:${ResourceUnavailableReason}` =>
    `sampler_failed:${reason}`,
);

const processOutcomes = [
  "cleanup_unknown",
  "registered",
  "spawn_unavailable:consumer_not_source_enabled",
  "spawn_unavailable:native_host",
  ...terminationOutcomes,
  ...samplerFailureOutcomes,
] satisfies readonly ProcessOutcome[];

const activeTreesMetric = Metric.gauge(
  "maia_node_process_resource_trees_active",
  { description: "Process trees owned by the node resource manager." },
);

const processOutcomesMetric = Metric.frequency(
  "maia_node_process_resource_outcomes_total",
  {
    description: "Bounded process-resource lifecycle outcomes.",
    preregisteredWords: processOutcomes,
  },
);

const samplerDurationMetric = Metric.histogram(
  "maia_node_process_resource_sampler_duration_ms",
  {
    boundaries: [1, 2, 5, 10, 25, 50, 100, 150, 200, 250, 500],
    description: "Shared process-resource sampler duration.",
  },
);

export const recordActiveTrees = (count: number) =>
  Metric.update(activeTreesMetric, count);

export const recordProcessOutcome = (outcome: ProcessOutcome) =>
  Metric.update(processOutcomesMetric, outcome);

export const recordSamplerDuration = (milliseconds: number) =>
  Metric.update(samplerDurationMetric, milliseconds);

export const recordSamplerHandleCloseFailure = () =>
  recordProcessOutcome("sampler_failed:sampler_handle_close_failed").pipe(
    Effect.andThen(
      Effect.logError(
        "maia.node.process_resource_sampler_handle_close_failed",
        new Map<string, unknown>([["reason", "sampler_handle_close_failed"]]),
      ),
    ),
  );
