import * as Schema from "effect/Schema";

import { FAULTS } from "../stories/lint.mjs";

/**
 * The `maia.bench/v1` run: one run of one story by one tool, as the metrics
 * collector writes it. The verifier's result is a required field, because a
 * pass or a failure never comes from the agent's own claim. A metric a run
 * cannot have is absent, never zero: `tokens` when the harness reports none and
 * `fault` when the run injected no fault. A new field or meaning needs
 * `maia.bench/v2`.
 *
 * The decoded shape is the `Run` type below; `decodeRun` returns it, so the
 * type checker proves the schema and the type agree.
 * @typedef {Readonly<{
 *   coldStartMs: Readonly<{ p50: number; p95: number; samples: number }>;
 *   cpuSeconds: number;
 *   driver: "agent" | "scripted";
 *   fault?: Readonly<{ injected: readonly [string, ...string[]]; recoverySeconds: number; workLost: number }>;
 *   id: string;
 *   idleRssBytes: number;
 *   installBytes: number;
 *   interventions: number;
 *   peakRssBytes: number;
 *   schema: "maia.bench/v1";
 *   startedAt: string;
 *   story: string;
 *   tokens?: Readonly<{ input: number; output: number }>;
 *   tool: Readonly<{ name: string; version: string }>;
 *   turns: number;
 *   verifier: Readonly<{ result: "pass" }> | Readonly<{ reason: string; result: "fail" | "unsupported" }>;
 *   wallSeconds: number;
 * }>} Run
 */

export const RUN_SCHEMA = "maia.bench/v1";

const strictDecodeOptions = /** @type {const} */ ({
  errors: "all",
  onExcessProperty: "error",
  reportInput: false,
});

const text = Schema.String.check(Schema.isMinLength(1));
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const amount = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

/** The result of a story verifier. A failure and `unsupported` give a reason. */
const verifierSchema = Schema.Union([
  Schema.Struct({ result: Schema.Literal("pass") }),
  Schema.Struct({
    reason: text,
    result: Schema.Literals(["fail", "unsupported"]),
  }),
]);

const runSchema = Schema.Struct({
  coldStartMs: Schema.Struct({
    p50: amount,
    p95: amount,
    samples: Schema.Int.check(Schema.isGreaterThan(0)),
  }),
  cpuSeconds: amount,
  driver: Schema.Literals(["agent", "scripted"]),
  fault: Schema.optionalKey(
    Schema.Struct({
      injected: Schema.NonEmptyArray(Schema.Literals(FAULTS)),
      recoverySeconds: amount,
      workLost: count,
    }),
  ),
  id: Schema.String.check(Schema.isPattern(/^[a-z\d][a-z\d._-]*$/u)),
  idleRssBytes: count,
  installBytes: count,
  interventions: count,
  peakRssBytes: count,
  schema: Schema.Literal(RUN_SCHEMA),
  startedAt: Schema.String.check(
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u),
  ),
  story: Schema.String.check(Schema.isPattern(/^[a-z][a-z\d-]*$/u)),
  tokens: Schema.optionalKey(Schema.Struct({ input: count, output: count })),
  tool: Schema.Struct({ name: text, version: text }),
  turns: count,
  verifier: verifierSchema,
  wallSeconds: amount,
});

const decode = Schema.decodeUnknownSync(runSchema);

/** The run's id, or `run` when the input has none. @param {unknown} input */
const nameOf = (input) =>
  typeof input === "object" &&
  input !== null &&
  "id" in input &&
  typeof input.id === "string"
    ? input.id
    : "run";

/**
 * Decodes a run. An invalid run throws one `<run id>: <problem>` line for each
 * problem, so a run without a verifier result gets named.
 * @param {unknown} input
 * @returns {Run}
 */
export const decodeRun = (input) => {
  try {
    return decode(input, strictDecodeOptions);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      message
        .replaceAll("\n  at ", " at ")
        .split("\n")
        .map((problem) => `${nameOf(input)}: ${problem}`)
        .join("\n"),
      { cause: error },
    );
  }
};
