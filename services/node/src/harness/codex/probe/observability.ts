import type { RuntimeProbeResult } from "@maiaos/protocol";
import { Duration, Effect, Metric } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";

const PROBE_OUTCOMES = [
  "failed:resource_cleanup_failed",
  "incompatible:handshake_failed",
  "incompatible:platform_unsupported",
  "incompatible:protocol_invalid",
  "incompatible:unsupported_version",
  "ready:compatible",
  "unavailable:executable_not_found",
] as const;

const makeProbeOutcomes = () =>
  Metric.frequency("maia_node_codex_probe_outcomes_total", {
    description: "Codex compatibility probe outcomes by bounded status.",
    preregisteredWords: PROBE_OUTCOMES,
  });

const makeProbeDuration = (status: string) =>
  Metric.withAttributes(
    Metric.histogram("maia_node_codex_probe_duration_ms", {
      boundaries: [10, 25, 50, 75, 100, 150, 250, 500, 1000, 2000],
      description: "End-to-end Codex compatibility probe duration.",
    }),
    { status },
  );

const resultOutcome = (result: RuntimeProbeResult): string =>
  result.status === "ready"
    ? "ready:compatible"
    : `${result.status}:${result.reason}`;

const resultExecutableVersion = (
  result: RuntimeProbeResult,
): string | undefined => {
  switch (result.status) {
    case "incompatible":
    case "ready":
      return result.executableVersion;
    case "unavailable":
      return;
  }
};

const resultAnnotations = (
  result: RuntimeProbeResult,
  milliseconds: number,
): Record<string, unknown> => {
  const executableVersion = resultExecutableVersion(result);
  return {
    probeDurationMs: milliseconds,
    ...(executableVersion === undefined
      ? {}
      : { probeExecutableVersion: executableVersion }),
    ...(result.status === "ready" ? {} : { probeReason: result.reason }),
    probeStatus: result.status,
  };
};

export const recordProbeResult = (
  result: RuntimeProbeResult,
  duration: Duration.Duration,
) =>
  Effect.gen(function* () {
    const milliseconds = Duration.toMillis(duration);
    yield* Effect.annotateCurrentSpan(resultAnnotations(result, milliseconds));
    yield* Metric.update(makeProbeOutcomes(), resultOutcome(result));
    yield* Metric.update(makeProbeDuration(result.status), milliseconds);
  });

export const recordProbeFailure = (
  failure: NodeRuntimeError,
  duration: Duration.Duration,
) =>
  Effect.gen(function* () {
    const milliseconds = Duration.toMillis(duration);
    yield* Effect.annotateCurrentSpan({
      probeDurationMs: milliseconds,
      probeReason: failure.code,
      probeStatus: "failed",
    });
    yield* Metric.update(makeProbeOutcomes(), `failed:${failure.code}`);
    yield* Metric.update(makeProbeDuration("failed"), milliseconds);
  });
