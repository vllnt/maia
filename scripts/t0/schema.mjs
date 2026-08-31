import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export const SCHEMA_VERSION = "maia.t0/evidence-manifest-v1";
export const REQUIRED_NODE_VERSION = "v24.19.0";
export const REQUIRED_PACKAGE_VERSION = "0.1.0";
export const COLLECTOR_BUDGET_MS = 5000;
export const PROCESS_TIMEOUT_MS = 8000;
export const MAXIMUM_OUTPUT_BYTES = 16 * 1024;
export const MAXIMUM_ARGV = 8;
export const MAXIMUM_FLAG_BYTES = 64;
export const MAXIMUM_PATH_BYTES = 4096;
export const MAXIMUM_DIRTY_FILE_BYTES = 2 * 1024 * 1024;
export const MAXIMUM_ARTIFACT_BYTES = 64 * 1024 * 1024;
export const MAXIMUM_PACKAGE_MANIFEST_BYTES = 64 * 1024;

export const CLASSIFIED_REASONS = /** @type {const} */ ([
  "artifact_missing",
  "fixture_required",
  "maia_node_unavailable",
  "network_isolation_unproven",
]);

export const REFERENCE_CLASSES = /** @type {const} */ ([
  "github-hosted-standard-macos-15-arm64",
  "local-unqualified",
]);

export const ARTIFACT_IDS = /** @type {const} */ ([
  "@maiaos/cli",
  "@maiaos/local-ipc",
  "@maiaos/node",
  "@maiaos/protocol",
  "@maiaos/sdk",
  "@maiaos/telemetry",
  "maia-cli-standalone",
  "maia-node-standalone",
]);

export const ADAPTER_IDS = /** @type {const} */ ([
  "codex",
  "cursor",
  "grok",
  "pi",
]);

export const CAPABILITY_IDS = /** @type {const} */ ([
  "authenticated_local_ipc",
  "clean_host_packed_install",
  "disconnected_network",
  "isolated_three_project_fixture",
  "node_background_rejected",
  "node_serve_rejected",
  "packed_0_1_0_tarball_closure",
  "sqlite_restart_identity",
]);

export const PACKED_PACKAGES = /** @type {const} */ ([
  {
    directory: "apps/cli",
    id: "@maiaos/cli",
    tarball: "maiaos-cli-0.1.0.tgz",
  },
  {
    directory: "packages/local-ipc",
    id: "@maiaos/local-ipc",
    tarball: "maiaos-local-ipc-0.1.0.tgz",
  },
  {
    directory: "services/node",
    id: "@maiaos/node",
    tarball: "maiaos-node-0.1.0.tgz",
  },
  {
    directory: "packages/protocol",
    id: "@maiaos/protocol",
    tarball: "maiaos-protocol-0.1.0.tgz",
  },
  {
    directory: "packages/sdk",
    id: "@maiaos/sdk",
    tarball: "maiaos-sdk-0.1.0.tgz",
  },
  {
    directory: "packages/telemetry",
    id: "@maiaos/telemetry",
    tarball: "maiaos-telemetry-0.1.0.tgz",
  },
]);

export const STANDALONE_ARTIFACTS = /** @type {const} */ ([
  {
    id: "maia-cli-standalone",
    relativePath: "apps/cli/dist/bin/maia.mjs",
  },
  {
    id: "maia-node-standalone",
    relativePath: "services/node/dist/bin/maia-node.mjs",
  },
]);

export const PACKAGE_INVENTORY_SCHEMA_VERSION = "maia.t0/package-inventory-v1";
export const PACKAGE_INVENTORY_BUDGET_MS = 60_000;
export const REQUIRED_PACKAGE_MANAGER = "pnpm@11.20.0";
export const MAXIMUM_PACK_OUTPUT_BYTES = 2 * 1024 * 1024;
export const MAXIMUM_PACK_ENTRIES = 4096;
export const MAXIMUM_PACKED_BYTES = MAXIMUM_ARTIFACT_BYTES;
export const MAXIMUM_UNPACKED_BYTES = MAXIMUM_ARTIFACT_BYTES;
export const MAXIMUM_NPM_VERSION_BYTES = 256;

export const PUBLIC_PACKAGE_IDS = /** @type {const} */ ([
  "@maiaos/cli",
  "@maiaos/local-ipc",
  "@maiaos/node",
  "@maiaos/protocol",
  "@maiaos/sdk",
  "@maiaos/telemetry",
]);

export const PUBLIC_PACKAGE_BINARIES = /** @type {const} */ ([
  { bin: "maia", id: "@maiaos/cli" },
  { bin: "maia-node", id: "@maiaos/node" },
]);

export const NODE_PACKAGE_EXECUTABLE_FILES = /** @type {const} */ ([
  "dist/bin/maia-process-host-darwin-arm64",
]);

export const INTENDED_UNCREATED_PACKAGE = /** @type {const} */ ({
  directory: "services/pi-managed-sdk",
  executable: "maia-pi-managed-sdk",
  id: "@maiaos/pi-managed-sdk",
});

export const PACKAGE_INVENTORY_REASONS = /** @type {const} */ ([
  "forbidden_entry",
  "identity_drift",
  "intended_identity_present",
  "pack_unproven",
  "publish_metadata_invalid",
  "version_not_release",
]);

export const PACK_FAILURE_REASONS = /** @type {const} */ ([
  "malformed_json",
  "manifest_invalid",
  "nonzero",
  "oversized",
  "spawn_error",
  "timeout",
]);

export const PACKAGE_LEAK_KINDS = /** @type {const} */ ([
  "credential",
  "lock",
  "plugin",
  "source",
  "workspace_protocol",
]);

const strictDecodeOptions = /** @type {const} */ ({
  errors: "all",
  onExcessProperty: "error",
  reportInput: false,
});

const untrustedDocumentDecodeOptions = /** @type {const} */ ({
  errors: "all",
  onExcessProperty: "ignore",
  reportInput: false,
});

/** @param {unknown} value */
export const asRecord = (value) =>
  Predicate.isObject(value) && !Array.isArray(value) ? value : undefined;

/** @template T @param {Schema.ConstraintDecoder<T>} schema */
const decoder = (schema) =>
  Schema.decodeUnknownSync(schema, strictDecodeOptions);

export const classifiedReasonSchema = Schema.Literals(CLASSIFIED_REASONS);
export const referenceClassSchema = Schema.Literals(REFERENCE_CLASSES);
export const artifactIdSchema = Schema.Literals(ARTIFACT_IDS);
export const adapterIdSchema = Schema.Literals(ADAPTER_IDS);
export const capabilityIdSchema = Schema.Literals(CAPABILITY_IDS);

export const unavailableSchema = Schema.Struct({
  reason: classifiedReasonSchema,
  status: Schema.Literal("unavailable"),
});

export const observedFileSchema = Schema.Struct({
  bytes: Schema.Int.check(Schema.isGreaterThan(0)),
  path: Schema.String,
  sha256: Schema.String,
  status: Schema.Literal("observed"),
});

export const packedArtifactSchema = Schema.Union([
  Schema.Struct({
    declaredVersion: Schema.String,
    id: artifactIdSchema,
    kind: Schema.Literal("npm-tarball"),
    reason: Schema.Literal("artifact_missing"),
    requiredVersion: Schema.Literal(REQUIRED_PACKAGE_VERSION),
    status: Schema.Literal("unavailable"),
  }),
  Schema.Struct({
    bytes: Schema.Int.check(Schema.isGreaterThan(0)),
    declaredVersion: Schema.String,
    id: artifactIdSchema,
    kind: Schema.Literal("npm-tarball"),
    path: Schema.String,
    requiredVersion: Schema.Literal(REQUIRED_PACKAGE_VERSION),
    sha256: Schema.String,
    status: Schema.Literal("observed"),
  }),
]);

export const standaloneArtifactSchema = Schema.Union([
  Schema.Struct({
    id: artifactIdSchema,
    kind: Schema.Literal("standalone"),
    reason: Schema.Literal("artifact_missing"),
    status: Schema.Literal("unavailable"),
  }),
  Schema.Struct({
    bytes: Schema.Int.check(Schema.isGreaterThan(0)),
    id: artifactIdSchema,
    kind: Schema.Literal("standalone"),
    path: Schema.String,
    sha256: Schema.String,
    status: Schema.Literal("observed"),
  }),
]);

export const classifiedRowSchema = Schema.Struct({
  id: Schema.String,
  reason: classifiedReasonSchema,
  status: Schema.Literal("unavailable"),
});

export const sourceIdentitySchema = Schema.Struct({
  digest: Schema.String,
  kind: Schema.Literals(["clean", "working-tree"]),
  revision: Schema.String,
});

export const hostSchema = Schema.Struct({
  arch: Schema.String,
  image: Schema.Struct({
    reason: Schema.Literal("reference_image_unproven"),
    status: Schema.Literal("unavailable"),
  }),
  osRelease: Schema.String,
  platform: Schema.String,
  referenceClass: referenceClassSchema,
});

export const limitsSchema = Schema.Struct({
  collectorBudgetMs: Schema.Literal(COLLECTOR_BUDGET_MS),
  maximumArgv: Schema.Literal(MAXIMUM_ARGV),
  maximumArtifactBytes: Schema.Literal(MAXIMUM_ARTIFACT_BYTES),
  maximumDirtyFileBytes: Schema.Literal(MAXIMUM_DIRTY_FILE_BYTES),
  maximumFlagBytes: Schema.Literal(MAXIMUM_FLAG_BYTES),
  maximumOutputBytes: Schema.Literal(MAXIMUM_OUTPUT_BYTES),
  processTimeoutMs: Schema.Literal(PROCESS_TIMEOUT_MS),
});

export const outcomeSchema = Schema.Struct({
  overall: Schema.Literal("fail_closed"),
  reasons: Schema.Array(classifiedReasonSchema),
  t0Complete: Schema.Literal(false),
});

export const evidenceManifestSchema = Schema.Struct({
  adapters: Schema.Array(classifiedRowSchema),
  artifacts: Schema.Array(
    Schema.Union([packedArtifactSchema, standaloneArtifactSchema]),
  ),
  capabilities: Schema.Array(classifiedRowSchema),
  capturedAt: Schema.String,
  claim: Schema.Literal("No T0 wave or story is closed."),
  cleanup: Schema.Struct({
    reason: Schema.Literal("dry_run_writes_no_state"),
    status: Schema.Literal("unused"),
  }),
  commandIds: unavailableSchema,
  completeness: Schema.Literal("diagnostic"),
  entityIds: unavailableSchema,
  fixture: unavailableSchema,
  host: hostSchema,
  limits: limitsSchema,
  mode: Schema.Literal("dry-run"),
  networkIsolation: unavailableSchema,
  nodeAvailability: unavailableSchema,
  nodeRuntime: Schema.String,
  outcome: outcomeSchema,
  rawOutputs: Schema.Struct({
    reason: Schema.Literal("dry_run_does_not_capture_output"),
    status: Schema.Literal("unavailable"),
  }),
  requiredNode: Schema.Literal(REQUIRED_NODE_VERSION),
  schemaVersion: Schema.Literal(SCHEMA_VERSION),
  source: sourceIdentitySchema,
  winClaim: Schema.Literal(false),
});

export const decodeEvidenceManifest = decoder(evidenceManifestSchema);
export const decodeClassifiedReason = decoder(classifiedReasonSchema);
export const decodeReferenceClass = decoder(referenceClassSchema);

export const publicPackageIdSchema = Schema.Literals(PUBLIC_PACKAGE_IDS);
export const packageInventoryReasonSchema = Schema.Literals(
  PACKAGE_INVENTORY_REASONS,
);
export const packFailureReasonSchema = Schema.Literals(PACK_FAILURE_REASONS);
export const packageLeakKindSchema = Schema.Literals(PACKAGE_LEAK_KINDS);

export const packageInventoryLimitsSchema = Schema.Struct({
  collectorBudgetMs: Schema.Literal(PACKAGE_INVENTORY_BUDGET_MS),
  maximumArgv: Schema.Literal(MAXIMUM_ARGV),
  maximumFlagBytes: Schema.Literal(MAXIMUM_FLAG_BYTES),
  maximumOutputBytes: Schema.Literal(MAXIMUM_OUTPUT_BYTES),
  maximumPackageManifestBytes: Schema.Literal(MAXIMUM_PACKAGE_MANIFEST_BYTES),
  maximumPackedBytes: Schema.Literal(MAXIMUM_PACKED_BYTES),
  maximumPackEntries: Schema.Literal(MAXIMUM_PACK_ENTRIES),
  maximumPackOutputBytes: Schema.Literal(MAXIMUM_PACK_OUTPUT_BYTES),
  maximumPathBytes: Schema.Literal(MAXIMUM_PATH_BYTES),
  maximumUnpackedBytes: Schema.Literal(MAXIMUM_UNPACKED_BYTES),
  processTimeoutMs: Schema.Literal(PROCESS_TIMEOUT_MS),
});

export const npmIdentitySchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("observed"),
    version: Schema.String,
  }),
  Schema.Struct({
    reason: Schema.Literal("pack_unproven"),
    status: Schema.Literal("unavailable"),
  }),
]);

export const intendedUncreatedSchema = Schema.Union([
  Schema.Struct({
    directory: Schema.Literal(INTENDED_UNCREATED_PACKAGE.directory),
    executable: Schema.Literal(INTENDED_UNCREATED_PACKAGE.executable),
    id: Schema.Literal(INTENDED_UNCREATED_PACKAGE.id),
    status: Schema.Literal("uncreated"),
  }),
  Schema.Struct({
    directory: Schema.Literal(INTENDED_UNCREATED_PACKAGE.directory),
    executable: Schema.Literal(INTENDED_UNCREATED_PACKAGE.executable),
    id: Schema.Literal(INTENDED_UNCREATED_PACKAGE.id),
    reason: Schema.Literal("intended_identity_present"),
    status: Schema.Literal("present"),
  }),
]);

export const observedPackSchema = Schema.Struct({
  createdTarball: Schema.Boolean,
  entryCount: Schema.Int.check(Schema.isGreaterThan(0)),
  filename: Schema.String,
  observedName: Schema.String,
  observedVersion: Schema.String,
  packedBytes: Schema.Int.check(Schema.isGreaterThan(0)),
  status: Schema.Literal("observed"),
  unpackedBytes: Schema.Int.check(Schema.isGreaterThan(0)),
});

export const unavailablePackSchema = Schema.Struct({
  reason: packFailureReasonSchema,
  status: Schema.Literal("unavailable"),
});

const packageInventoryRowFields = {
  bin: Schema.Array(Schema.String),
  declaredName: Schema.String,
  declaredVersion: Schema.String,
  directory: Schema.String,
  enginesNode: Schema.String,
  filesDeclared: Schema.Boolean,
  hasExports: Schema.Boolean,
  leaks: Schema.Array(packageLeakKindSchema),
  nameScope: Schema.Literals(["invalid", "maiaos"]),
  pack: Schema.Union([observedPackSchema, unavailablePackSchema]),
  packageManager: Schema.String,
  private: Schema.Boolean,
  publishAccess: Schema.String,
  reasons: Schema.Array(packageInventoryReasonSchema),
  requiredVersion: Schema.Literal(REQUIRED_PACKAGE_VERSION),
};

export const packageInventoryRowSchema = Schema.Struct({
  ...packageInventoryRowFields,
  id: publicPackageIdSchema,
});

/** @param {string} id */
export const packageInventoryRowSchemaFor = (id) =>
  Schema.Struct({
    ...packageInventoryRowFields,
    id: Schema.Literal(id),
  });

export const packageInventoryPackagesSchema = Schema.Tuple([
  packageInventoryRowSchemaFor("@maiaos/cli"),
  packageInventoryRowSchemaFor("@maiaos/local-ipc"),
  packageInventoryRowSchemaFor("@maiaos/node"),
  packageInventoryRowSchemaFor("@maiaos/protocol"),
  packageInventoryRowSchemaFor("@maiaos/sdk"),
  packageInventoryRowSchemaFor("@maiaos/telemetry"),
]);

export const packageInventoryOutcomeSchema = Schema.Struct({
  overall: Schema.Literal("fail_closed"),
  reasons: Schema.Array(packageInventoryReasonSchema),
  t0Complete: Schema.Literal(false),
});

export const packageInventorySchema = Schema.Struct({
  capturedAt: Schema.String,
  claim: Schema.Literal("No T0 wave or story is closed."),
  cleanup: Schema.Struct({
    reason: Schema.Literal("dry_run_writes_no_state"),
    status: Schema.Literal("unused"),
  }),
  completeness: Schema.Literal("diagnostic"),
  intendedUncreated: intendedUncreatedSchema,
  limits: packageInventoryLimitsSchema,
  mode: Schema.Literal("dry-run"),
  nodeRuntime: Schema.String,
  npm: npmIdentitySchema,
  outcome: packageInventoryOutcomeSchema,
  packages: packageInventoryPackagesSchema,
  requiredNode: Schema.Literal(REQUIRED_NODE_VERSION),
  requiredPackageVersion: Schema.Literal(REQUIRED_PACKAGE_VERSION),
  schemaVersion: Schema.Literal(PACKAGE_INVENTORY_SCHEMA_VERSION),
  winClaim: Schema.Literal(false),
});

export const decodePackageInventory = decoder(packageInventorySchema);

const nonEmptyStringSchema = Schema.NonEmptyString;
const stringValueRecordSchema = Schema.Record(Schema.String, Schema.String);
const optionalStringValueRecordSchema = Schema.optionalKey(
  stringValueRecordSchema,
);
const declaredBinSchema = Schema.Union([
  nonEmptyStringSchema,
  Schema.Record(Schema.String, nonEmptyStringSchema),
]);
const untrustedPackageManifestSchema = Schema.Struct({
  bin: Schema.optionalKey(declaredBinSchema),
  dependencies: optionalStringValueRecordSchema,
  devDependencies: optionalStringValueRecordSchema,
  engines: Schema.optionalKey(
    Schema.Struct({
      node: Schema.optionalKey(Schema.String),
    }),
  ),
  exports: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.Unknown)]),
  ),
  files: Schema.optionalKey(Schema.Array(nonEmptyStringSchema)),
  name: nonEmptyStringSchema,
  optionalDependencies: optionalStringValueRecordSchema,
  packageManager: Schema.optionalKey(Schema.String),
  peerDependencies: optionalStringValueRecordSchema,
  private: Schema.optionalKey(Schema.Boolean),
  publishConfig: Schema.optionalKey(
    Schema.Struct({
      access: Schema.optionalKey(Schema.String),
      executableFiles: Schema.optionalKey(Schema.Array(nonEmptyStringSchema)),
    }),
  ),
  version: nonEmptyStringSchema,
});

const decodeUntrustedPackageManifestDocument = Schema.decodeUnknownResult(
  untrustedPackageManifestSchema,
  untrustedDocumentDecodeOptions,
);

/**
 * @typedef {object} UntrustedPackageManifestFields
 * @property {readonly string[]} bin
 * @property {Readonly<Record<string, string>>} [dependencies]
 * @property {Readonly<Record<string, string>>} [devDependencies]
 * @property {string} enginesNode
 * @property {boolean} filesDeclared
 * @property {boolean} hasExports
 * @property {string} name
 * @property {Readonly<Record<string, string>>} [optionalDependencies]
 * @property {string} packageManager
 * @property {Readonly<Record<string, string>>} [peerDependencies]
 * @property {boolean} private
 * @property {string} publishAccess
 * @property {readonly string[]} publishExecutableFiles
 * @property {string} version
 */

/**
 * @typedef {object} InvalidUntrustedPackageManifest
 * @property {"manifest_invalid"} reason
 * @property {"invalid"} status
 */

/**
 * @typedef {object} ValidUntrustedPackageManifest
 * @property {"ok"} status
 * @property {UntrustedPackageManifestFields} value
 */

/** @param {string} [value] */
const declaredOrUndeclared = (value) =>
  typeof value === "string" && value.length > 0 ? value : "undeclared";

/**
 * @param {string | Readonly<Record<string, string>>} [bin]
 * @returns {readonly string[]}
 */
const projectedBinNames = (bin) => {
  if (typeof bin === "string") return ["default"];
  if (bin === undefined) return [];
  return Object.keys(bin).toSorted((left, right) => (left < right ? -1 : 1));
};

/**
 * @param {unknown} exportsValue
 * @returns {boolean}
 */
const projectedHasExports = (exportsValue) =>
  Predicate.isObject(exportsValue) &&
  !Array.isArray(exportsValue) &&
  Object.keys(exportsValue).length > 0;

/**
 * @template T
 * @param {string} name
 * @param {T} [value]
 */
const optionalProjectedField = (name, value) =>
  value === undefined ? {} : { [name]: value };

const invalidUntrustedPackageManifest = () =>
  /** @type {InvalidUntrustedPackageManifest} */ ({
    reason: "manifest_invalid",
    status: "invalid",
  });

/**
 * @param {{
 *   bin?: string | Readonly<Record<string, string>>;
 *   dependencies?: Readonly<Record<string, string>>;
 *   devDependencies?: Readonly<Record<string, string>>;
 *   engines?: { readonly node?: string };
 *   exports?: unknown;
 *   files?: readonly string[];
 *   name: string;
 *   optionalDependencies?: Readonly<Record<string, string>>;
 *   packageManager?: string;
 *   peerDependencies?: Readonly<Record<string, string>>;
 *   private?: boolean;
 *   publishConfig?: {
 *     readonly access?: string;
 *     readonly executableFiles?: readonly string[];
 *   };
 *   version: string;
 * }} document
 * @returns {ValidUntrustedPackageManifest}
 */
const projectUntrustedPackageManifest = (document) => ({
  status: "ok",
  value: {
    bin: projectedBinNames(document.bin),
    ...optionalProjectedField("dependencies", document.dependencies),
    ...optionalProjectedField("devDependencies", document.devDependencies),
    enginesNode: declaredOrUndeclared(document.engines?.node),
    filesDeclared: document.files !== undefined && document.files.length > 0,
    hasExports: projectedHasExports(document.exports),
    name: document.name,
    ...optionalProjectedField(
      "optionalDependencies",
      document.optionalDependencies,
    ),
    packageManager: declaredOrUndeclared(document.packageManager),
    ...optionalProjectedField("peerDependencies", document.peerDependencies),
    private: document.private === true,
    publishAccess: declaredOrUndeclared(document.publishConfig?.access),
    publishExecutableFiles: [
      ...(document.publishConfig?.executableFiles ?? []),
    ].toSorted((left, right) => (left < right ? -1 : 1)),
    version: document.version,
  },
});

/**
 * Compact Maia-owned projection of an untrusted package.json document.
 * The decoder drops extra top-level npm keys and fails closed when a known
 * key has the wrong type.
 *
 * @param {unknown} value
 * @returns {InvalidUntrustedPackageManifest | ValidUntrustedPackageManifest}
 */
export const decodeUntrustedPackageManifest = (value) =>
  Result.match(decodeUntrustedPackageManifestDocument(value), {
    onFailure: invalidUntrustedPackageManifest,
    onSuccess: projectUntrustedPackageManifest,
  });
