import * as Schema from "effect/Schema";

import { suites } from "../catalog/index.mjs";

/**
 * The `maia.metrics/v1` snapshot: one measurement run of one source revision
 * on one machine. Metric metadata (owner, unit, direction, policy) lives in
 * the catalog, so a snapshot stays small and the current catalog reads an
 * old one. A new field or meaning needs `maia.metrics/v2`.
 */

export const snapshotSchemaVersion = "maia.metrics/v1";

const strictDecodeOptions = /** @type {const} */ ({
  errors: "all",
  onExcessProperty: "error",
  reportInput: false,
});

const metricIdentity = {
  metric: Schema.String.check(
    Schema.isPattern(/^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+$/u),
  ),
  subject: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
};

/** A deterministic value: bytes or a count. */
const exactMeasurementSchema = Schema.Struct({
  ...metricIdentity,
  value: Schema.Finite,
});

/** Repeated observations; `value` is their median. */
const sampledMeasurementSchema = Schema.Struct({
  ...metricIdentity,
  samples: Schema.NonEmptyArray(Schema.Finite),
  value: Schema.Finite,
});

/** A metric this run could not measure, and why. */
const unavailableMeasurementSchema = Schema.Struct({
  ...metricIdentity,
  reason: Schema.String.check(Schema.isMinLength(1)),
  status: Schema.Literal("unavailable"),
});

const measurementSchema = Schema.Union([
  exactMeasurementSchema,
  sampledMeasurementSchema,
  unavailableMeasurementSchema,
]);

const snapshotSchema = Schema.Struct({
  createdAt: Schema.String,
  environment: Schema.Struct({
    arch: Schema.String,
    ci: Schema.Boolean,
    cpuCount: Schema.Int,
    cpuModel: Schema.String,
    loadAverage: Schema.Array(Schema.Finite),
    memoryBytes: Schema.Int,
    node: Schema.String,
    platform: Schema.String,
  }),
  measurements: Schema.Array(measurementSchema),
  schema: Schema.Literal(snapshotSchemaVersion),
  source: Schema.Struct({
    dirty: Schema.Boolean,
    revision: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)),
  }),
  suites: Schema.Array(Schema.Literals(suites)),
});

/**
 * The decoded shapes; `decodeSnapshot` checks that the schemas agree.
 * @typedef {import("../catalog/index.mjs").Suite} Suite
 * @typedef {Readonly<{ metric: string; subject?: string; value: number }>} ExactMeasurement
 * @typedef {Readonly<{ metric: string; samples: readonly [number, ...number[]]; subject?: string; value: number }>} SampledMeasurement
 * @typedef {Readonly<{ metric: string; reason: string; status: "unavailable"; subject?: string }>} UnavailableMeasurement
 * @typedef {ExactMeasurement | SampledMeasurement | UnavailableMeasurement} Measurement
 * @typedef {Readonly<{
 *   arch: string;
 *   ci: boolean;
 *   cpuCount: number;
 *   cpuModel: string;
 *   loadAverage: ReadonlyArray<number>;
 *   memoryBytes: number;
 *   node: string;
 *   platform: string;
 * }>} SnapshotEnvironment
 * @typedef {Readonly<{
 *   createdAt: string;
 *   environment: SnapshotEnvironment;
 *   measurements: ReadonlyArray<Measurement>;
 *   schema: "maia.metrics/v1";
 *   source: Readonly<{ dirty: boolean; revision: string }>;
 *   suites: ReadonlyArray<Suite>;
 * }>} Snapshot
 */

/** The key that identifies a measurement inside a snapshot. @param {Readonly<{ metric: string; subject?: string }>} measurement */
export const measurementKey = ({ metric, subject }) =>
  subject === undefined ? metric : `${metric}[${subject}]`;

/** @param {Measurement} measurement @returns {measurement is UnavailableMeasurement} */
export const isUnavailable = (measurement) => "status" in measurement;

/** @param {Measurement} measurement @returns {measurement is SampledMeasurement} */
export const isSampled = (measurement) => "samples" in measurement;

/**
 * Decodes and checks a snapshot; a measurement key may appear once.
 * @param {unknown} input
 * @returns {Snapshot}
 */
export const decodeSnapshot = (input) => {
  const snapshot = Schema.decodeUnknownSync(snapshotSchema)(
    input,
    strictDecodeOptions,
  );
  const keys = snapshot.measurements.map((measurement) =>
    measurementKey(measurement),
  );
  const duplicate = keys.find((key, index) => keys.indexOf(key) !== index);
  if (duplicate !== undefined) {
    throw new Error(`The snapshot measures ${duplicate} twice.`);
  }
  return snapshot;
};
