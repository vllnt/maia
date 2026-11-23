import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";

const buildMetadataSchemaVersion = "maia.native-process-host-build/v1";
const releaseManifestSchemaVersion = "maia.release-manifest/v1";
const bomReferenceField = "bom-ref";
const digestPattern = /^[0-9a-f]{64}$/u;
const controlCharacterPattern = /\p{Cc}/u;
const sourceRevisionPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const safeTargetTriplePattern = /^(?:darwin-arm64|linux-x64|win32-x64)$/u;
const maximumArtifactBytes = 4 * 1024 * 1024;
const maximumBuildMetadataBytes = 1024 * 1024;
const maximumNativeArtifacts = 4;
const maximumReleaseEvidenceItems = 16;
const maximumRuntimeDependencies = 32;
const maximumSourceFiles = 64;
const maximumCompilerFlags = 128;
const maximumStringBytes = 16 * 1024;
const buildArtifactFields = ["bytes", "path", "sha256"];
const compilerFields = ["flags", "identity", "path", "sdkPath", "sdkVersion"];
const nativeBuildMetadataFields = [
  "artifact",
  "compiler",
  "protocolVersion",
  "releaseQualified",
  "runtimeDependencies",
  "schemaVersion",
  "signing",
  "source",
  "targetTriple",
];
const signingFields = ["state"];
const sourceFields = ["files", "revision"];

/** @param {string} targetTriple */
const nativeProcessHostBasename = (targetTriple) =>
  `maia-process-host-${targetTriple}${targetTriple === "win32-x64" ? ".exe" : ""}`;

export const nativeNoticeHeading = "Native artifact notices";
export { verifyReleaseManifest } from "./release-manifest-verifier.mjs";

/**
 * @typedef {Readonly<{
 *   artifactPath: string,
 *   buildMetadataPath: string,
 *   missingReleaseEvidence: ReadonlyArray<string>,
 *   runtimeNotice: string,
 * }>} NativeArtifactInput
 * @typedef {Readonly<{
 *   artifact: Readonly<{ bytes: number; path: string; sha256: string }>,
 *   compiler: Readonly<{
 *     flags: ReadonlyArray<string>,
 *     identity: string,
 *     path: string,
 *     sdkPath: string,
 *     sdkVersion: string,
 *   }>,
 *   protocolVersion: number,
 *   releaseQualified: boolean,
 *   runtimeDependencies: ReadonlyArray<string>,
 *   schemaVersion: string,
 *   signing: Readonly<{ state: string }>,
 *   source: Readonly<{
 *     files: Readonly<Record<string, string>>,
 *     revision: string,
 *   }>,
 *   targetTriple: string,
 * }>} NativeBuildMetadata
 * @typedef {Readonly<{
 *   artifactPath: string,
 *   buildMetadataPath: string,
 *   metadata: NativeBuildMetadata,
 *   missingReleaseEvidence: ReadonlyArray<string>,
 *   runtimeNotice: string,
 * }>} NativeArtifactEvidence
 * @typedef {Readonly<{
 *   bytes: number,
 *   path: string,
 *   role: string,
 *   sha256: string,
 * }>} BoundArtifact
 * @typedef {Readonly<{
 *   artifactName: string,
 *   displayName: string,
 *   generatorPath: string,
 *   manifestName: string,
 *   missingReleaseEvidence: ReadonlyArray<string>,
 *   nativeArtifacts: ReadonlyArray<NativeArtifactEvidence>,
 *   packageName: string,
 *   paths: Readonly<{
 *     executable: string,
 *     launcher?: string,
 *     metafile: string,
 *     notices: string,
 *     outputDirectory: string,
 *     panelDirectory?: string,
 *     sbom: string,
 *     sourceMap: string,
 *   }>,
 *   repositoryRoot: string,
 *   version: string,
 * }>} ReleaseManifestInput
 */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {unknown} value @param {ReadonlyArray<string>} fields @param {string} label */
const requireExactFields = (value, fields, label) => {
  if (!isObject(value)) throw new TypeError(`${label} is invalid.`);
  const actual = Object.keys(value).toSorted();
  const expected = fields.toSorted();
  if (
    actual.length !== expected.length ||
    actual.some((field, index) => field !== expected[index])
  ) {
    throw new TypeError(`${label} is invalid.`);
  }
  return value;
};

/** @param {string} value */
const byteLength = (value) => Buffer.byteLength(value, "utf8");

/** @param {unknown} value @param {string} label @param {number} [maximumBytes] */
const requireString = (value, label, maximumBytes = maximumStringBytes) => {
  if (
    typeof value !== "string" ||
    value === "" ||
    controlCharacterPattern.test(value) ||
    byteLength(value) > maximumBytes
  ) {
    throw new TypeError(`${label} is invalid.`);
  }
  return value;
};

/** @param {unknown} value @param {string} label */
const requireDigest = (value, label) => {
  const digest = requireString(value, label, 64);
  if (!digestPattern.test(digest)) throw new TypeError(`${label} is invalid.`);
  return digest;
};

/** @param {unknown} value @param {string} label */
const requirePositiveSafeInteger = (value, label) => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`${label} is invalid.`);
  }
  return value;
};

/** @param {unknown} value @param {string} label @param {number} limit */
const requireStrings = (value, label, limit) => {
  if (!Array.isArray(value) || value.length > limit) {
    throw new TypeError(`${label} is invalid.`);
  }
  return value.map((entry, index) =>
    requireString(entry, `${label}[${String(index)}]`),
  );
};

/** @param {string} path */
const sha256 = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

/** @param {string} repositoryRoot @param {string} path */
const workspacePath = (repositoryRoot, path) =>
  relative(repositoryRoot, path).split(sep).join("/");

/** @param {string} repositoryRoot @param {string} path @param {string} label */
const resolveWorkspacePath = (repositoryRoot, path, label) => {
  if (isAbsolute(path) || path.split("/").includes("..")) {
    throw new TypeError(`${label} is invalid.`);
  }
  const resolvedRoot = resolve(repositoryRoot);
  const resolvedPath = resolve(resolvedRoot, path);
  if (
    resolvedPath === resolvedRoot ||
    !resolvedPath.startsWith(`${resolvedRoot}${sep}`)
  ) {
    throw new TypeError(`${label} is invalid.`);
  }
  return resolvedPath;
};

/** @param {string} path @param {number} maximumBytes @param {string} label */
const requireRegularFile = (path, maximumBytes, label) => {
  const metadata = lstatSync(path);
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.size <= 0 ||
    metadata.size > maximumBytes
  ) {
    throw new Error(`${label} is invalid.`);
  }
  return metadata;
};

/** @param {unknown} value @param {string} label */
const requireStringRecord = (value, label) => {
  if (!isObject(value)) throw new TypeError(`${label} is invalid.`);
  const entries = Object.entries(value);
  if (entries.length === 0 || entries.length > maximumSourceFiles) {
    throw new TypeError(`${label} is invalid.`);
  }
  return Object.fromEntries(
    entries.map(([path, digest]) => [
      requireString(path, `${label} path`),
      requireDigest(digest, `${label} digest`),
    ]),
  );
};

/** @param {unknown} value */
const parseCompiler = (value) => {
  const compiler = requireExactFields(
    value,
    compilerFields,
    "Native compiler evidence",
  );
  return {
    flags: requireStrings(
      compiler.flags,
      "Native compiler flags",
      maximumCompilerFlags,
    ),
    identity: requireString(compiler.identity, "Native compiler identity"),
    path: requireString(compiler.path, "Native compiler path"),
    sdkPath: requireString(compiler.sdkPath, "Native SDK path"),
    sdkVersion: requireString(compiler.sdkVersion, "Native SDK version"),
  };
};

/** @param {unknown} value */
const parseSource = (value) => {
  const source = requireExactFields(
    value,
    sourceFields,
    "Native source evidence",
  );
  const revision = requireString(source.revision, "Native source revision");
  if (!sourceRevisionPattern.test(revision)) {
    throw new TypeError("Native source revision is invalid.");
  }
  return {
    files: requireStringRecord(source.files, "Native source files"),
    revision,
  };
};

/** @param {unknown} value */
const parseBuildArtifact = (value) => {
  const artifact = requireExactFields(
    value,
    buildArtifactFields,
    "Native build artifact evidence",
  );
  return {
    bytes: requirePositiveSafeInteger(artifact.bytes, "Native artifact bytes"),
    path: requireString(artifact.path, "Native artifact path"),
    sha256: requireDigest(artifact.sha256, "Native artifact digest"),
  };
};

/** @param {unknown} value */
const parseTargetTriple = (value) => {
  const targetTriple = requireString(value, "Native target triple");
  if (!safeTargetTriplePattern.test(targetTriple)) {
    throw new TypeError("Native target triple is invalid.");
  }
  return targetTriple;
};

/** @param {unknown} value */
const parseProtocolVersion = (value) => {
  const protocolVersion = requirePositiveSafeInteger(
    value,
    "Native protocol version",
  );
  if (protocolVersion !== 1 && protocolVersion !== 2 && protocolVersion !== 3) {
    throw new TypeError("Native protocol version is invalid.");
  }
  return protocolVersion;
};

/** @param {unknown} value */
const parseSigning = (value) => {
  const signing = requireExactFields(
    value,
    signingFields,
    "Native signing evidence",
  );
  if (signing.state !== "missing_release_signature") {
    throw new TypeError("Native signing evidence is invalid.");
  }
  return {
    state: requireString(signing.state, "Native signing state"),
  };
};

/** @param {Record<string, unknown>} value @param {1 | 2 | 3} protocolVersion */
const parseBuildMetadataLayout = (value, protocolVersion) => {
  if (
    value.protocolVersion !== protocolVersion ||
    value.schemaVersion !== buildMetadataSchemaVersion ||
    value.releaseQualified !== false
  ) {
    throw new TypeError("Native build metadata is invalid.");
  }
  return {
    artifact: parseBuildArtifact(value.artifact),
    compiler: parseCompiler(value.compiler),
    protocolVersion,
    releaseQualified: value.releaseQualified,
    runtimeDependencies: requireStrings(
      value.runtimeDependencies,
      "Native runtime dependencies",
      maximumRuntimeDependencies,
    ),
    schemaVersion: value.schemaVersion,
    signing: parseSigning(value.signing),
    source: parseSource(value.source),
    targetTriple: parseTargetTriple(value.targetTriple),
  };
};

/** @param {unknown} value */
const parseBuildMetadata = (value) => {
  const metadata = requireExactFields(
    value,
    nativeBuildMetadataFields,
    "Native build metadata",
  );
  const protocolVersion = parseProtocolVersion(metadata.protocolVersion);
  switch (protocolVersion) {
    case 1:
      return parseBuildMetadataLayout(metadata, 1);
    case 2:
      return parseBuildMetadataLayout(metadata, 2);
    case 3:
      return parseBuildMetadataLayout(metadata, 3);
  }
};

/** @param {string} repositoryRoot @param {Readonly<Record<string, string>>} files */
const verifySourceFiles = (repositoryRoot, files) => {
  Object.entries(files).forEach(([path, expectedDigest]) => {
    const resolved = resolveWorkspacePath(
      repositoryRoot,
      path,
      "Native source path",
    );
    requireRegularFile(
      resolved,
      maximumBuildMetadataBytes,
      "Native source file",
    );
    if (sha256(resolved) !== expectedDigest) {
      throw new Error("Native source evidence is stale.");
    }
  });
};

/** @param {NativeArtifactInput} input @param {string} outputDirectory */
const resolveNativeArtifactPaths = (input, outputDirectory) => {
  const artifactPath = resolve(input.artifactPath);
  const buildMetadataPath = resolve(input.buildMetadataPath);
  if (
    dirname(artifactPath) !== resolve(outputDirectory) ||
    dirname(buildMetadataPath) !== resolve(outputDirectory) ||
    buildMetadataPath !== `${artifactPath}.build.json`
  ) {
    throw new Error(
      "Native artifact evidence must be a direct release sibling.",
    );
  }
  return { artifactPath, buildMetadataPath };
};

/** @param {string} path */
const readNativeBuildMetadata = (path) => {
  requireRegularFile(path, maximumBuildMetadataBytes, "Native build metadata");
  return parseBuildMetadata(
    /** @type {unknown} */ (JSON.parse(readFileSync(path, "utf8"))),
  );
};

/** @param {Readonly<{ artifactBytes: number; artifactPath: string; metadata: NativeBuildMetadata; repositoryRoot: string }>} input */
const verifyNativeArtifactIdentity = (input) => {
  const expectedPath = workspacePath(input.repositoryRoot, input.artifactPath);
  if (
    input.metadata.artifact.path !== expectedPath ||
    input.metadata.artifact.bytes !== input.artifactBytes ||
    input.metadata.artifact.sha256 !== sha256(input.artifactPath) ||
    basename(input.artifactPath) !==
      nativeProcessHostBasename(input.metadata.targetTriple)
  ) {
    throw new Error(
      "Native artifact build evidence does not match the artifact.",
    );
  }
};

/** @param {NativeBuildMetadata} metadata @param {NativeArtifactInput} input */
const readMissingNativeReleaseEvidence = (metadata, input) => {
  const missing = requireStrings(
    input.missingReleaseEvidence,
    "Missing native release evidence",
    maximumReleaseEvidenceItems,
  );
  if (
    (metadata.releaseQualified && missing.length > 0) ||
    (!metadata.releaseQualified && missing.length === 0)
  ) {
    throw new Error("Native release qualification evidence is inconsistent.");
  }
  return missing;
};

/**
 * @param {NativeArtifactInput} input
 * @param {string} outputDirectory
 * @param {string} repositoryRoot
 * @returns {NativeArtifactEvidence}
 */
const collectNativeArtifact = (input, outputDirectory, repositoryRoot) => {
  const { artifactPath, buildMetadataPath } = resolveNativeArtifactPaths(
    input,
    outputDirectory,
  );
  const artifactStat = requireRegularFile(
    artifactPath,
    maximumArtifactBytes,
    "Native artifact",
  );
  const metadata = readNativeBuildMetadata(buildMetadataPath);
  verifyNativeArtifactIdentity({
    artifactBytes: artifactStat.size,
    artifactPath,
    metadata,
    repositoryRoot,
  });
  verifySourceFiles(repositoryRoot, metadata.source.files);
  return {
    artifactPath,
    buildMetadataPath,
    metadata,
    missingReleaseEvidence: readMissingNativeReleaseEvidence(metadata, input),
    runtimeNotice: requireString(
      input.runtimeNotice,
      "Native runtime notice",
      4096,
    ),
  };
};

/**
 * @param {Readonly<{
 *   nativeArtifacts?: ReadonlyArray<NativeArtifactInput>,
 *   outputDirectory: string,
 *   repositoryRoot: string,
 * }>} input
 * @returns {ReadonlyArray<NativeArtifactEvidence>}
 */
export const collectNativeArtifacts = (input) => {
  const nativeArtifacts = input.nativeArtifacts ?? [];
  if (nativeArtifacts.length > maximumNativeArtifacts) {
    throw new Error("The release exceeds the native-artifact count bound.");
  }
  const evidence = nativeArtifacts.map((artifact) =>
    collectNativeArtifact(
      artifact,
      input.outputDirectory,
      input.repositoryRoot,
    ),
  );
  const paths = evidence.flatMap(({ artifactPath, buildMetadataPath }) => [
    artifactPath,
    buildMetadataPath,
  ]);
  if (new Set(paths).size !== paths.length) {
    throw new Error("The release contains duplicate native artifacts.");
  }
  return evidence.toSorted((left, right) =>
    left.metadata.targetTriple.localeCompare(right.metadata.targetTriple),
  );
};

/** @param {NativeArtifactEvidence} evidence @param {string} repositoryRoot */
const nativeSbomProperties = (evidence, repositoryRoot) => [
  { name: "maia:source-kind", value: "workspace-native" },
  {
    name: "maia:source-files",
    value: JSON.stringify(evidence.metadata.source.files),
  },
  { name: "maia:source-revision", value: evidence.metadata.source.revision },
  { name: "maia:target-triple", value: evidence.metadata.targetTriple },
  {
    name: "maia:protocol-version",
    value: String(evidence.metadata.protocolVersion),
  },
  { name: "maia:compiler", value: evidence.metadata.compiler.identity },
  { name: "maia:compiler-path", value: evidence.metadata.compiler.path },
  {
    name: "maia:compiler-flags",
    value: JSON.stringify(evidence.metadata.compiler.flags),
  },
  { name: "maia:sdk-path", value: evidence.metadata.compiler.sdkPath },
  { name: "maia:sdk-version", value: evidence.metadata.compiler.sdkVersion },
  {
    name: "maia:build-metadata",
    value: workspacePath(repositoryRoot, evidence.buildMetadataPath),
  },
  {
    name: "maia:release-qualified",
    value: String(evidence.metadata.releaseQualified),
  },
];

/** @param {NativeArtifactEvidence} evidence @param {string} version @param {string} repositoryRoot */
export const makeNativeSbomComponent = (evidence, version, repositoryRoot) => ({
  [bomReferenceField]: `file:${basename(evidence.artifactPath)}@sha256:${evidence.metadata.artifact.sha256}`,
  evidence: {
    occurrences: [
      { location: workspacePath(repositoryRoot, evidence.artifactPath) },
    ],
  },
  hashes: [{ alg: "SHA-256", content: evidence.metadata.artifact.sha256 }],
  name: basename(evidence.artifactPath),
  properties: nativeSbomProperties(evidence, repositoryRoot),
  scope: "required",
  type: "file",
  version,
});

/** @param {ReadonlyArray<NativeArtifactEvidence>} evidence @param {string} repositoryRoot */
export const makeNativeNoticeLines = (evidence, repositoryRoot) =>
  evidence.length === 0
    ? []
    : [
        "",
        nativeNoticeHeading,
        "",
        "Generated from the exact native build metadata. Do not edit by hand.",
        ...evidence.flatMap((artifact) => [
          "",
          `Artifact: ${workspacePath(repositoryRoot, artifact.artifactPath)}`,
          `Target: ${artifact.metadata.targetTriple}`,
          `Compiler: ${artifact.metadata.compiler.identity}`,
          `SDK: ${artifact.metadata.compiler.sdkVersion}`,
          `Signing: ${artifact.metadata.signing.state}`,
          `Compiler/runtime notice: ${artifact.runtimeNotice}`,
          "Runtime dependencies:",
          ...(artifact.metadata.runtimeDependencies.length === 0
            ? ["  none"]
            : artifact.metadata.runtimeDependencies.map(
                (dependency) => `  ${dependency}`,
              )),
        ]),
      ];

/** @param {string} repositoryRoot @param {string} path @param {string} role */
const boundArtifact = (repositoryRoot, path, role) => {
  const metadata = requireRegularFile(
    path,
    maximumArtifactBytes * 4,
    "Bound release artifact",
  );
  return {
    bytes: metadata.size,
    path: workspacePath(repositoryRoot, path),
    role,
    sha256: sha256(path),
  };
};

/**
 * The application is what starts: the launcher when the build has one, whose
 * bundle then ships beside it as `application-main`.
 * @param {ReleaseManifestInput} input
 */
const applicationArtifacts = ({ paths, repositoryRoot }) =>
  paths.launcher === undefined
    ? [boundArtifact(repositoryRoot, paths.executable, "application")]
    : [
        boundArtifact(repositoryRoot, paths.launcher, "application"),
        boundArtifact(repositoryRoot, paths.executable, "application-main"),
      ];

/**
 * Every file of the local panel's build, when the release ships one. A link
 * fails here, like any other bound file.
 * @param {ReleaseManifestInput} input
 */
const panelArtifacts = ({ paths, repositoryRoot }) => {
  const { panelDirectory } = paths;
  return panelDirectory === undefined
    ? []
    : readdirSync(panelDirectory, { encoding: "utf8", recursive: true })
        .map((entry) => resolve(panelDirectory, entry))
        .filter((path) => !lstatSync(path).isDirectory())
        .map((path) => boundArtifact(repositoryRoot, path, "panel"));
};

/** @param {ReleaseManifestInput} input */
const collectBoundReleaseArtifacts = (input) =>
  [
    ...applicationArtifacts(input),
    ...panelArtifacts(input),
    boundArtifact(input.repositoryRoot, input.paths.sourceMap, "source-map"),
    boundArtifact(input.repositoryRoot, input.paths.metafile, "build-metafile"),
    boundArtifact(input.repositoryRoot, input.paths.notices, "notices"),
    boundArtifact(input.repositoryRoot, input.paths.sbom, "sbom"),
    ...input.nativeArtifacts.flatMap((artifact) => [
      boundArtifact(
        input.repositoryRoot,
        artifact.artifactPath,
        "native-helper",
      ),
      boundArtifact(
        input.repositoryRoot,
        artifact.buildMetadataPath,
        "native-build-metadata",
      ),
    ]),
  ].toSorted((left, right) => left.path.localeCompare(right.path));

/** @param {ReleaseManifestInput} input */
const collectMissingReleaseEvidence = (input) => [
  ...new Set(
    [
      ...requireStrings(
        input.missingReleaseEvidence,
        "Missing release evidence",
        maximumReleaseEvidenceItems,
      ),
      ...input.nativeArtifacts.flatMap(
        (artifact) => artifact.missingReleaseEvidence,
      ),
      ...(input.nativeArtifacts.length === 0
        ? ["qualified-native-process-host"]
        : []),
    ].toSorted((left, right) => left.localeCompare(right)),
  ),
];

/** @param {ReadonlyArray<BoundArtifact>} artifacts */
const releaseFootprint = (artifacts) => ({
  artifactCount: artifacts.length,
  boundArtifactBytes: artifacts.reduce(
    (total, artifact) => total + artifact.bytes,
    0,
  ),
  combinedCeiling: "not_accepted",
  status: "measured_without_accepted_ceiling",
  unmeasured: [
    "archive-bytes",
    "unpacked-install-bytes",
    "production-dependency-closure",
    "helper-handshake-latency",
    "helper-cold-start-latency",
    "helper-incremental-rss",
    "helper-handle-count",
  ],
});

/** @param {ReleaseManifestInput} input */
const nativeManifestEntries = (input) =>
  input.nativeArtifacts.map((artifact) => ({
    artifactPath: workspacePath(input.repositoryRoot, artifact.artifactPath),
    buildMetadataPath: workspacePath(
      input.repositoryRoot,
      artifact.buildMetadataPath,
    ),
    missingReleaseEvidence: artifact.missingReleaseEvidence,
    releaseQualified: artifact.metadata.releaseQualified,
    targetTriple: artifact.metadata.targetTriple,
  }));

/** @param {ReleaseManifestInput} input @param {ReadonlyArray<BoundArtifact>} artifacts @param {ReadonlyArray<string>} missingReleaseEvidence */
const makeReleaseManifest = (input, artifacts, missingReleaseEvidence) => {
  const application = artifacts.find(({ role }) => role === "application");
  if (application === undefined) {
    throw new Error("The release manifest has no application artifact.");
  }
  return {
    application: {
      name: input.packageName,
      path: application.path,
      sha256: application.sha256,
      version: input.version,
    },
    artifacts,
    footprint: releaseFootprint(artifacts),
    generator: input.generatorPath,
    nativeArtifacts: nativeManifestEntries(input),
    release: {
      missingEvidence: missingReleaseEvidence,
      qualified: missingReleaseEvidence.length === 0,
    },
    schemaVersion: releaseManifestSchemaVersion,
  };
};

/** @param {ReleaseManifestInput} input */
export const writeReleaseManifest = (input) => {
  if (!/^[A-Za-z0-9._-]+\.release\.json$/u.test(input.manifestName)) {
    throw new TypeError("The release manifest name is invalid.");
  }
  const releaseManifestPath = resolve(
    input.paths.outputDirectory,
    input.manifestName,
  );
  const artifacts = collectBoundReleaseArtifacts(input);
  const manifest = makeReleaseManifest(
    input,
    artifacts,
    collectMissingReleaseEvidence(input),
  );
  writeFileSync(
    releaseManifestPath,
    `${JSON.stringify(manifest, undefined, 2)}\n`,
  );
  return releaseManifestPath;
};
