import type { TurnTokenUsage } from "@maiaos/protocol";
import { Clock, Effect, Metric } from "effect";

import type { CodexAdapterDiscriminator } from "../session-protocol.js";

export type CodexTurnOutcome =
  | "completed"
  | "failed:approval_required"
  | "failed:repository_changed"
  | "failed:runtime_failed"
  | "failed:turn_rejected"
  | "interrupted"
  | "unknown:output_limit_exceeded"
  | "unknown:protocol_invalid"
  | "unknown:runtime_exited"
  | "unknown:turn_deadline_exceeded";

const TURN_OUTCOMES = [
  "completed",
  "interrupted",
  "failed:approval_required",
  "failed:repository_changed",
  "failed:runtime_failed",
  "failed:turn_rejected",
  "unknown:output_limit_exceeded",
  "unknown:protocol_invalid",
  "unknown:runtime_exited",
  "unknown:turn_deadline_exceeded",
] as const;

const makeTurnOutcomes = () =>
  Metric.frequency("maia_node_codex_turn_outcomes_total", {
    description: "Codex turn outcomes by bounded lifecycle result.",
    preregisteredWords: TURN_OUTCOMES,
  });

const makeTurnDuration = (outcome: CodexTurnOutcome) =>
  Metric.withAttributes(
    Metric.histogram("maia_node_codex_turn_duration_ms", {
      boundaries: [25, 50, 100, 250, 500, 1000, 5000, 30_000, 300_000],
      description: "Codex turn dispatch through durable terminal outcome.",
    }),
    { outcome },
  );

const makeTurnTokens = (
  kind: "cached_input" | "input" | "output" | "reasoning_output" | "total",
) =>
  Metric.withAttributes(
    Metric.histogram("maia_node_codex_turn_tokens", {
      boundaries: [32, 128, 512, 2048, 8192, 32_768, 131_072],
      description: "Codex turn token usage by bounded token category.",
    }),
    { kind },
  );

const recordTokenUsage = (usage: TurnTokenUsage) =>
  Effect.all(
    [
      Metric.update(makeTurnTokens("cached_input"), usage.cachedInputTokens),
      Metric.update(makeTurnTokens("input"), usage.inputTokens),
      Metric.update(makeTurnTokens("output"), usage.outputTokens),
      Metric.update(
        makeTurnTokens("reasoning_output"),
        usage.reasoningOutputTokens,
      ),
      Metric.update(makeTurnTokens("total"), usage.totalTokens),
    ],
    { concurrency: "unbounded", discard: true },
  );

const discriminatorUtf8 = new TextEncoder();
const maximumDiscriminatorBytes = 256;

export const encodeCodexAdapterDiscriminator = (
  discriminator: CodexAdapterDiscriminator,
): string => {
  const encoded = JSON.stringify(discriminator);
  if (
    discriminatorUtf8.encode(encoded).byteLength <= maximumDiscriminatorBytes
  ) {
    return encoded;
  }
  return JSON.stringify({
    issueCode: discriminator.issueCode,
    method: "unknown",
    stage: discriminator.stage,
  });
};

export const annotateCodexAdapterDiscriminator = (
  discriminator: CodexAdapterDiscriminator,
) =>
  Effect.annotateCurrentSpan({
    adapterIssueCode: discriminator.issueCode,
    adapterMethod: discriminator.method,
    adapterStage: discriminator.stage,
  });

export const recordCodexTurnOutcome = (
  outcome: CodexTurnOutcome,
  startedAtNanos: bigint,
  usage?: TurnTokenUsage,
) =>
  Effect.gen(function* () {
    const finishedAtNanos = yield* Clock.monotonicTimeNanos;
    const durationMilliseconds =
      Number(finishedAtNanos - startedAtNanos) / 1_000_000;
    yield* Effect.annotateCurrentSpan({
      turnDurationMs: durationMilliseconds,
      turnOutcome: outcome,
    });
    yield* Metric.update(makeTurnOutcomes(), outcome);
    yield* Metric.update(makeTurnDuration(outcome), durationMilliseconds);
    if (usage !== undefined) yield* recordTokenUsage(usage);
  });
