import * as Schema from "effect/Schema";

import { recordedAtEffectSchema } from "../envelope/effect-schema.js";

import { NODE_SNAPSHOT_FORMAT } from "./format.js";

/** The most tables a manifest counts. A bound the Node's own schema stays under. */
const MAXIMUM_COUNTED_ENTITIES = 1024;

/** A snapshot file on the Node's machine: an absolute path. */
const snapshotPath = Schema.String.check(
  Schema.isBetweenLength(2, 4096),
  Schema.isPattern(/^\/[^\0]*$/u),
);

const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const schemaVersion = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const nodeVersion = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/u),
);

/** Rows per table of the Node's database, keyed by table name. */
const counts = Schema.Record(
  Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{0,127}$/u)),
  count,
).check(
  Schema.makeFilter(
    (value) => Object.keys(value).length <= MAXIMUM_COUNTED_ENTITIES,
    { expected: `at most ${String(MAXIMUM_COUNTED_ENTITIES)} entities` },
  ),
);

/**
 * What a snapshot leaves out. Secret values stay in the Node's secret store
 * (a keychain, systemd credentials or owner-private files), never in the
 * database, so the snapshot holds their names and digests, never a value.
 */
const excluded = Schema.Array(Schema.Literal("secret-values"));

/**
 * The first line of a snapshot file. `payload` names the bytes that follow
 * the line: a consistent copy of the Node's database, its size and its
 * SHA-256 digest. `counts` holds the rows of every table in that copy.
 */
export const nodeSnapshotManifestEffectSchema = Schema.Struct({
  counts,
  createdAt: recordedAtEffectSchema,
  excluded,
  format: Schema.Literal(NODE_SNAPSHOT_FORMAT),
  nodeVersion,
  payload: Schema.Struct({ bytes: count, digest }),
  schemaVersion,
});

export const nodeSnapshotCreateParametersEffectSchema = Schema.Struct({
  path: snapshotPath,
});
export const nodeSnapshotCreateResultEffectSchema = Schema.Struct({
  bytes: count,
  manifest: nodeSnapshotManifestEffectSchema,
  method: Schema.Literal("node.snapshot.create"),
  path: snapshotPath,
});

export const nodeSnapshotRestorePreviewParametersEffectSchema = Schema.Struct({
  path: snapshotPath,
});

/**
 * What a restore of the snapshot would replace: this Node's version, schema
 * version and rows per table now. `migrates` is true when the snapshot's
 * schema is older than this Node's, so the Node would migrate it at its next
 * start. A newer schema fails the preview.
 */
export const nodeSnapshotRestorePreviewResultEffectSchema = Schema.Struct({
  current: Schema.Struct({ counts, nodeVersion, schemaVersion }),
  manifest: nodeSnapshotManifestEffectSchema,
  method: Schema.Literal("node.snapshot.restore.preview"),
  migrates: Schema.Boolean,
  path: snapshotPath,
});

export const nodeSnapshotRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("node.snapshot.create"),
    parameters: nodeSnapshotCreateParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.snapshot.restore.preview"),
    parameters: nodeSnapshotRestorePreviewParametersEffectSchema,
  }),
]);

export const nodeSnapshotResultEffectSchema = Schema.Union([
  nodeSnapshotCreateResultEffectSchema,
  nodeSnapshotRestorePreviewResultEffectSchema,
]);
