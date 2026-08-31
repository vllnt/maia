import * as Schema from "effect/Schema";

export const BENCHMARK_VERSION = "orchestration-readiness/v1";
export const CATALOG_SCHEMA_VERSION =
  "maia.benchmark/orchestration-readiness-catalog-v1";
export const REPORT_SCHEMA_VERSION =
  "maia.benchmark/orchestration-readiness-report-v1";
export const REQUIRED_NODE_VERSION = "v24.19.0";
export const REQUIRED_MAIA_VERSION = "0.1.0";
export const REQUIRED_ORCA_VERSION = "1.4.182";
export const REQUIRED_LOCAL_ARTIFACT_SCHEMA_VERSION =
  "maia.npm-local-artifacts/v1alpha1";
export const REQUIRED_ORCA_CATALOG_SCHEMA_VERSION = 1;
export const REQUIRED_ORCA_BUNDLE_IDENTIFIER = "com.stablyai.orca";
export const REQUIRED_ORCA_TEAM_IDENTIFIER = "6CX3WHS9HZ";

const strictDecodeOptions = /** @type {const} */ ({
  errors: "all",
  onExcessProperty: "error",
  reportInput: false,
});

const nonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);
const positiveIntegerSchema = Schema.Int.check(Schema.isGreaterThan(0));

const unavailableSchema = Schema.Struct({
  reason: Schema.String,
  status: Schema.Literal("unavailable"),
});

const fileIdentitySchema = Schema.Union([
  unavailableSchema,
  Schema.Struct({
    bytes: nonNegativeIntegerSchema,
    path: Schema.String,
    sha256: Schema.String,
    status: Schema.Literal("observed"),
  }),
]);

const sourceIdentitySchema = Schema.Union([
  unavailableSchema,
  Schema.Struct({
    digest: Schema.String,
    kind: Schema.Literals(["clean", "working-tree"]),
    revision: Schema.String,
    status: Schema.Literal("observed"),
  }),
]);

const hostIdentitySchema = Schema.Union([
  unavailableSchema,
  Schema.Struct({
    arch: Schema.String,
    cpuCount: positiveIntegerSchema,
    cpuModel: Schema.String,
    hardwareModel: Schema.Union([Schema.String, unavailableSchema]),
    memoryBytes: positiveIntegerSchema,
    osBuild: Schema.Union([Schema.String, unavailableSchema]),
    osRelease: Schema.String,
    platform: Schema.String,
    referenceClass: Schema.Literals([
      "github-hosted-standard-macos-15-arm64",
      "local-unqualified",
    ]),
    status: Schema.Literal("observed"),
  }),
]);

const runtimeStatusSchema = Schema.Union([
  unavailableSchema,
  Schema.Struct({
    bytes: nonNegativeIntegerSchema,
    reachable: Schema.Boolean,
    responseSha256: Schema.String,
    state: Schema.String,
    status: Schema.Literal("observed"),
    version: Schema.optionalKey(Schema.String),
  }),
]);

const maiaCatalogSchema = Schema.Union([
  unavailableSchema,
  Schema.Struct({
    bytes: nonNegativeIntegerSchema,
    families: Schema.Array(
      Schema.Struct({
        candidateUsageCount: nonNegativeIntegerSchema,
        implementedUsageCount: nonNegativeIntegerSchema,
        name: Schema.String,
      }),
    ),
    registryDigest: Schema.String,
    responseSha256: Schema.String,
    status: Schema.Literal("observed"),
    version: Schema.String,
  }),
]);

const releasePackageSchema = Schema.Struct({
  bytes: positiveIntegerSchema,
  file: Schema.String,
  id: Schema.String,
  integrity: Schema.String,
  sha256: Schema.String,
  version: Schema.Literal(REQUIRED_MAIA_VERSION),
});

const releaseArtifactsSchema = Schema.Union([
  unavailableSchema,
  Schema.Struct({
    directory: Schema.String,
    evidence: Schema.Struct({
      cleanHost: Schema.Boolean,
      ordinaryProductComposition: Schema.Boolean,
      registryProvenance: Schema.Boolean,
    }),
    manifest: fileIdentitySchema,
    matchesSourceRevision: Schema.Boolean,
    nodeVersion: Schema.String,
    packages: Schema.Array(releasePackageSchema),
    releaseQualified: Schema.Boolean,
    revision: Schema.String,
    schemaVersion: Schema.Literal(REQUIRED_LOCAL_ARTIFACT_SCHEMA_VERSION),
    status: Schema.Literal("observed"),
    version: Schema.Literal(REQUIRED_MAIA_VERSION),
  }),
]);

const signatureIdentitySchema = Schema.Union([
  unavailableSchema,
  Schema.Struct({
    authority: Schema.String,
    cdHashSha256: Schema.String,
    hardenedRuntime: Schema.Boolean,
    identifier: Schema.String,
    notarizationStapled: Schema.Boolean,
    status: Schema.Literal("observed"),
    teamIdentifier: Schema.String,
    timestamp: Schema.String,
    verified: Schema.Boolean,
  }),
]);

const orcaBundleSchema = Schema.Union([
  unavailableSchema,
  Schema.Struct({
    asarIntegritySha256: Schema.String,
    bundleIdentifier: Schema.String,
    bundlePath: Schema.String,
    bundleVersion: Schema.String,
    files: Schema.Array(
      Schema.Struct({ id: Schema.String, identity: fileIdentitySchema }),
    ),
    shortVersion: Schema.String,
    signature: signatureIdentitySchema,
    status: Schema.Literal("observed"),
  }),
]);

const orcaCatalogSchema = Schema.Union([
  unavailableSchema,
  Schema.Struct({
    bytes: positiveIntegerSchema,
    commandCount: positiveIntegerSchema,
    commands: Schema.Array(Schema.String),
    responseSha256: Schema.String,
    schemaVersion: Schema.Literal(REQUIRED_ORCA_CATALOG_SCHEMA_VERSION),
    status: Schema.Literal("observed"),
  }),
]);

const guideIdentitySchema = Schema.Struct({
  bytes: positiveIntegerSchema,
  name: Schema.String,
  responseSha256: Schema.String,
  status: Schema.Literal("observed"),
});

const guideCollectionSchema = Schema.Union([
  unavailableSchema,
  Schema.Struct({
    guides: Schema.Array(guideIdentitySchema),
    status: Schema.Literal("observed"),
  }),
]);

const catalogCaseSchema = Schema.Struct({
  availableAfter: Schema.Literals(["A1", "A3", "A5"]),
  id: Schema.Literals(["B0", "B1", "B2", "B3", "B4", "B5", "B6", "B7"]),
  outcome: Schema.String,
  requiredMaiaFamilies: Schema.Array(Schema.String),
  requiredOrcaCommands: Schema.Array(Schema.String),
  requiresModel: Schema.Boolean,
  requiresRuntime: Schema.Boolean,
});

const maiaPackageSchema = Schema.Struct({
  file: Schema.String,
  id: Schema.String,
});

const catalogSchema = Schema.Struct({
  benchmarkVersion: Schema.Literal(BENCHMARK_VERSION),
  cases: Schema.Array(catalogCaseSchema),
  maiaPackages: Schema.Array(maiaPackageSchema),
  schemaVersion: Schema.Literal(CATALOG_SCHEMA_VERSION),
});

const classifiedCaseSchema = Schema.Struct({
  availableAfter: Schema.Literals(["A1", "A3", "A5"]),
  id: Schema.Literals(["B0", "B1", "B2", "B3", "B4", "B5", "B6", "B7"]),
  missingMaiaFamilies: Schema.Array(Schema.String),
  missingOrcaCommands: Schema.Array(Schema.String),
  outcome: Schema.String,
  reason: Schema.String,
  requiresModel: Schema.Boolean,
  requiresRuntime: Schema.Boolean,
  status: Schema.Literals(["blocked", "diagnostic", "measurable"]),
});

const reportSchema = Schema.Struct({
  benchmarkVersion: Schema.Literal(BENCHMARK_VERSION),
  capturedAt: Schema.String,
  cases: Schema.Array(classifiedCaseSchema),
  claim: Schema.Literal("No performance winner is claimed."),
  effects: Schema.Struct({
    modelCalls: Schema.Literal(0),
    productMutations: Schema.Literal(0),
    runtimeStarts: Schema.Literal(0),
  }),
  identity: Schema.Struct({
    host: hostIdentitySchema,
    maia: Schema.Struct({
      catalog: maiaCatalogSchema,
      cli: fileIdentitySchema,
      node: fileIdentitySchema,
      nodeExecutable: fileIdentitySchema,
      nodeRuntime: Schema.String,
      releaseArtifacts: releaseArtifactsSchema,
      status: runtimeStatusSchema,
    }),
    orca: Schema.Struct({
      bundle: orcaBundleSchema,
      catalog: orcaCatalogSchema,
      guides: guideCollectionSchema,
      status: runtimeStatusSchema,
    }),
    source: sourceIdentitySchema,
  }),
  mode: Schema.Literal("inventory-dry-run"),
  qualificationEligible: Schema.Boolean,
  schemaVersion: Schema.Literal(REPORT_SCHEMA_VERSION),
  verdict: Schema.Literal("diagnostic"),
  winClaim: Schema.Literal(false),
});

/** @param {unknown} input */
export const decodeOrchestrationReadinessCatalog = (input) =>
  Schema.decodeUnknownSync(catalogSchema)(input, strictDecodeOptions);

/** @param {unknown} input */
export const decodeOrchestrationReadinessReport = (input) =>
  Schema.decodeUnknownSync(reportSchema)(input, strictDecodeOptions);

export const orchestrationReadinessSchemas = Object.freeze({
  catalog: catalogSchema,
  report: reportSchema,
});
