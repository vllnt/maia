import { Duration, Effect, Metric } from "effect";

export type CodexSessionOperation = "resume" | "start";
export type CodexSessionOutcome =
  "activation_failed" | "ready" | "runtime_exited";

const SESSION_OUTCOMES = [
  "resume:activation_failed",
  "resume:ready",
  "resume:runtime_exited",
  "start:activation_failed",
  "start:ready",
  "start:runtime_exited",
] as const;

const makeSessionOutcomes = () =>
  Metric.frequency("maia_node_codex_session_outcomes_total", {
    description: "Codex session lifecycle outcomes by bounded operation.",
    preregisteredWords: SESSION_OUTCOMES,
  });

const makeActivationDuration = (
  operation: CodexSessionOperation,
  outcome: "activation_failed" | "ready",
) =>
  Metric.withAttributes(
    Metric.histogram("maia_node_codex_session_activation_duration_ms", {
      boundaries: [25, 50, 100, 250, 500, 1000, 2000],
      description: "Codex process start or resume through durable binding.",
    }),
    { operation, outcome },
  );

const makeActiveSessions = () =>
  Metric.gauge("maia_node_codex_sessions_active", {
    description: "Currently owned Codex session runtime processes.",
  });

export const recordActiveCodexSessions = (count: number) =>
  Metric.update(makeActiveSessions(), count);

export const recordCodexSessionOutcome = (
  operation: CodexSessionOperation,
  outcome: CodexSessionOutcome,
) =>
  Effect.gen(function* () {
    yield* Effect.annotateCurrentSpan({
      sessionOperation: operation,
      sessionOutcome: outcome,
    });
    yield* Metric.update(makeSessionOutcomes(), `${operation}:${outcome}`);
  });

export const recordCodexSessionActivation = (
  operation: CodexSessionOperation,
  outcome: "activation_failed" | "ready",
  duration: Duration.Duration,
) =>
  Effect.gen(function* () {
    const milliseconds = Duration.toMillis(duration);
    yield* Effect.annotateCurrentSpan({
      sessionActivationDurationMs: milliseconds,
      sessionOperation: operation,
      sessionOutcome: outcome,
    });
    yield* Metric.update(makeSessionOutcomes(), `${operation}:${outcome}`);
    yield* Metric.update(
      makeActivationDuration(operation, outcome),
      milliseconds,
    );
  });
