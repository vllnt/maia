import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { basename, isAbsolute, resolve, sep } from "node:path";

const bomReferenceField = "bom-ref";
const buildMetadataSchemaVersion = "maia.native-process-host-build/v1";
const releaseManifestSchemaVersion = "maia.release-manifest/v1";
const digestPattern = /^[0-9a-f]{64}$/u;
const controlCharacterPattern = /\p{Cc}/u;
const sourceRevisionPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const targetTriplePattern = /^(?:darwin-arm64|linux-x64|win32-x64)$/u;
const maximumArtifactBytes = 16 * 1024 * 1024;
const maximumBuildMetadataBytes = 1024 * 1024;
const maximumManifestBytes = 1024 * 1024;
const maximumNativeArtifacts = 4;
const maximumReleaseEvidenceItems = 32;
const maximumCompilerFlags = 128;
const maximumRuntimeDependencies = 32;
const maximumSourceFiles = 64;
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
const singletonArtifactRoles = [
  "application",
  "build-metafile",
  "notices",
  "sbom",
  "source-map",
];
const nativeArtifactRoles = ["native-build-metadata", "native-helper"];
/** The bundle a launcher imports; a build without a launcher has none. */
const optionalArtifactRoles = ["application-main"];
/** Each file of the local panel's build; a release without a panel lists none. */
const panelArtifactRole = "panel";
const requiredUnmeasuredFootprint = [
  "archive-bytes",
  "helper-cold-start-latency",
  "helper-handle-count",
  "helper-handshake-latency",
  "helper-incremental-rss",
  "production-dependency-closure",
  "unpacked-install-bytes",
];

/** @param {string} targetTriple */
const nativeProcessHostBasename = (targetTriple) =>
  `maia-process-host-${targetTriple}${targetTriple === "win32-x64" ? ".exe" : ""}`;

/**
 * @typedef {Readonly<{
 *   bytes: number,
 *   path: string,
 *   role: string,
 *   sha256: string,
 * }>} BoundArtifact
 * @typedef {Readonly<{
 *   artifactPath: string,
 *   buildMetadataPath: string,
 *   missingReleaseEvidence: ReadonlyArray<string>,
 *   releaseQualified: boolean,
 *   targetTriple: string,
 * }>} NativeManifestArtifact
 * @typedef {NativeManifestArtifact & Readonly<{
 *   artifact: BoundArtifact,
 *   buildMetadata: BoundArtifact,
 *   protocolVersion: 1 | 2 | 3,
 *   signingState: "missing_release_signature",
 *   sourceRevision: string,
 * }>} VerifiedNativeManifestArtifact
 * @typedef {Readonly<{
 *   artifact: Readonly<{ bytes: number; path: string; sha256: string }>,
 *   protocolVersion: 1 | 2 | 3,
 *   releaseQualified: false,
 *   signingState: "missing_release_signature",
 *   sourceRevision: string,
 *   targetTriple: string,
 * }>} NativeBuildMetadataIdentity
 * @typedef {Record<string, unknown> & Readonly<{
 *   application: Record<string, unknown>,
 *   footprint: Record<string, unknown>,
 *   nativeArtifacts: ReadonlyArray<unknown>,
 *   release: Record<string, unknown>,
 * }>} ReleaseManifestRoot
 * @typedef {Readonly<{
 *   components: ReadonlyArray<Record<string, unknown>>,
 *   dependencies: ReadonlyArray<unknown>,
 *   rootComponent: Record<string, unknown>,
 *   rootReference: string,
 * }>} SbomContents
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

/** @param {unknown} value @param {string} label @param {number} [maximumBytes] */
const requireString = (value, label, maximumBytes = maximumStringBytes) => {
  if (
    typeof value !== "string" ||
    value === "" ||
    controlCharacterPattern.test(value) ||
    Buffer.byteLength(value, "utf8") > maximumBytes
  ) {
    throw new TypeError(`${label} is invalid.`);
  }
  return value;
};

/** @param {unknown} value @param {string} label */
const requireDigest = (value, label) => {
  const digest = requireString(value, label);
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

/** @param {unknown} value @param {string} label */
const requireStringRecord = (value, label) => {
  if (!isObject(value)) throw new TypeError(`${label} is invalid.`);
  const entries = Object.entries(value);
  if (entries.length === 0 || entries.length > maximumSourceFiles) {
    throw new TypeError(`${label} is invalid.`);
  }
  entries.forEach(([path, digest]) => {
    requireString(path, `${label} path`);
    requireDigest(digest, `${label} digest`);
  });
};

/** @param {unknown} value @returns {1 | 2 | 3} */
const parseNativeProtocolVersion = (value) => {
  const protocolVersion = requirePositiveSafeInteger(
    value,
    "Native protocol version",
  );
  switch (protocolVersion) {
    case 1:
      return 1;
    case 2:
      return 2;
    case 3:
      return 3;
    default:
      throw new TypeError("Native protocol version is invalid.");
  }
};

/** @param {unknown} value */
const parseNativeBuildArtifact = (value) => {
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
const verifyNativeCompiler = (value) => {
  const compiler = requireExactFields(
    value,
    compilerFields,
    "Native compiler evidence",
  );
  requireStrings(compiler.flags, "Native compiler flags", maximumCompilerFlags);
  requireString(compiler.identity, "Native compiler identity");
  requireString(compiler.path, "Native compiler path");
  requireString(compiler.sdkPath, "Native SDK path");
  requireString(compiler.sdkVersion, "Native SDK version");
};

/** @param {unknown} value @returns {"missing_release_signature"} */
const verifyNativeSigning = (value) => {
  const signing = requireExactFields(
    value,
    signingFields,
    "Native signing evidence",
  );
  if (signing.state !== "missing_release_signature") {
    throw new TypeError("Native signing evidence is invalid.");
  }
  return "missing_release_signature";
};

/** @param {unknown} value */
const verifyNativeSource = (value) => {
  const source = requireExactFields(
    value,
    sourceFields,
    "Native source evidence",
  );
  const revision = requireString(source.revision, "Native source revision");
  requireStringRecord(source.files, "Native source files");
  if (!sourceRevisionPattern.test(revision)) {
    throw new TypeError("Native source evidence is invalid.");
  }
  return revision;
};

/** @param {unknown} value */
const parseNativeTargetTriple = (value) => {
  const targetTriple = requireString(value, "Native target triple");
  if (!targetTriplePattern.test(targetTriple)) {
    throw new TypeError("Native target triple is invalid.");
  }
  return targetTriple;
};

/** @param {Record<string, unknown>} value @param {1 | 2 | 3} protocolVersion @returns {NativeBuildMetadataIdentity} */
const parseNativeBuildMetadataLayout = (value, protocolVersion) => {
  const artifact = parseNativeBuildArtifact(value.artifact);
  const targetTriple = parseNativeTargetTriple(value.targetTriple);
  verifyNativeCompiler(value.compiler);
  const signingState = verifyNativeSigning(value.signing);
  const sourceRevision = verifyNativeSource(value.source);
  requireStrings(
    value.runtimeDependencies,
    "Native runtime dependencies",
    maximumRuntimeDependencies,
  );
  if (
    value.protocolVersion !== protocolVersion ||
    value.schemaVersion !== buildMetadataSchemaVersion ||
    value.releaseQualified !== false
  ) {
    throw new TypeError("Native build metadata is invalid.");
  }
  return {
    artifact,
    protocolVersion,
    releaseQualified: false,
    signingState,
    sourceRevision,
    targetTriple,
  };
};

/** @param {unknown} value @returns {NativeBuildMetadataIdentity} */
const parseNativeBuildMetadata = (value) => {
  const metadata = requireExactFields(
    value,
    nativeBuildMetadataFields,
    "Native build metadata",
  );
  const protocolVersion = parseNativeProtocolVersion(metadata.protocolVersion);
  switch (protocolVersion) {
    case 1:
      return parseNativeBuildMetadataLayout(metadata, 1);
    case 2:
      return parseNativeBuildMetadataLayout(metadata, 2);
    case 3:
      return parseNativeBuildMetadataLayout(metadata, 3);
  }
};

/** @param {string} path */
const sha256 = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

/** @param {string} repositoryRoot @param {string} path */
const resolveWorkspacePath = (repositoryRoot, path) => {
  if (isAbsolute(path) || path.split("/").includes("..")) {
    throw new TypeError("Release artifact path is invalid.");
  }
  const resolvedRoot = resolve(repositoryRoot);
  const resolvedPath = resolve(resolvedRoot, path);
  if (!resolvedPath.startsWith(`${resolvedRoot}${sep}`)) {
    throw new TypeError("Release artifact path is invalid.");
  }
  return resolvedPath;
};

/** @param {string} path @param {number} limit @param {string} label */
const requireRegularFile = (path, limit, label) => {
  const metadata = lstatSync(path);
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.size <= 0 ||
    metadata.size > limit
  ) {
    throw new Error(`${label} is invalid.`);
  }
  return metadata;
};

/** @param {unknown} value @returns {BoundArtifact} */
const parseBoundArtifact = (value) => {
  if (!isObject(value)) {
    throw new TypeError("The release manifest artifact is invalid.");
  }
  return {
    bytes: requirePositiveSafeInteger(value.bytes, "Release artifact bytes"),
    path: requireString(value.path, "Release artifact path"),
    role: requireString(value.role, "Release artifact role"),
    sha256: requireDigest(value.sha256, "Release artifact digest"),
  };
};

/** @param {unknown} value */
const parseBoundArtifacts = (value) => {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) {
    throw new TypeError("The release manifest artifact set is invalid.");
  }
  const artifacts = value.map(parseBoundArtifact);
  if (new Set(artifacts.map(({ path }) => path)).size !== artifacts.length) {
    throw new Error("The release manifest contains duplicate artifacts.");
  }
  return artifacts;
};

/** @param {ReadonlyArray<BoundArtifact>} artifacts @param {number} nativeCount */
const verifyArtifactRoles = (artifacts, nativeCount) => {
  const counts = new Map(
    [
      ...singletonArtifactRoles,
      ...optionalArtifactRoles,
      ...nativeArtifactRoles,
      panelArtifactRole,
    ].map((role) => [
      role,
      artifacts.filter((artifact) => artifact.role === role).length,
    ]),
  );
  const unexpected = artifacts.some(({ role }) => !counts.has(role));
  const invalidSingleton = singletonArtifactRoles.some(
    (role) => counts.get(role) !== 1,
  );
  const invalidOptional = optionalArtifactRoles.some(
    (role) => (counts.get(role) ?? 0) > 1,
  );
  const invalidNative = nativeArtifactRoles.some(
    (role) => counts.get(role) !== nativeCount,
  );
  if (unexpected || invalidSingleton || invalidOptional || invalidNative) {
    throw new Error("The release manifest artifact roles are invalid.");
  }
};

/** @param {string} manifestPath @returns {ReleaseManifestRoot} */
const readReleaseManifestRoot = (manifestPath) => {
  requireRegularFile(manifestPath, maximumManifestBytes, "Release manifest");
  const value = /** @type {unknown} */ (
    JSON.parse(readFileSync(manifestPath, "utf8"))
  );
  if (
    !isObject(value) ||
    value.schemaVersion !== releaseManifestSchemaVersion ||
    !isObject(value.application) ||
    !isObject(value.footprint) ||
    !isObject(value.release) ||
    !Array.isArray(value.nativeArtifacts)
  ) {
    throw new TypeError("The release manifest is invalid.");
  }
  return /** @type {ReleaseManifestRoot} */ (value);
};

/** @param {ReadonlyArray<BoundArtifact>} artifacts @param {string} repositoryRoot */
const verifyBoundArtifacts = (artifacts, repositoryRoot) => {
  artifacts.forEach((artifact) => {
    const path = resolveWorkspacePath(repositoryRoot, artifact.path);
    const metadata = requireRegularFile(
      path,
      maximumArtifactBytes,
      "Release artifact",
    );
    if (metadata.size !== artifact.bytes || sha256(path) !== artifact.sha256) {
      throw new Error("The release manifest artifact identity is stale.");
    }
  });
};

/** @param {Record<string, unknown>} footprint @param {ReadonlyArray<BoundArtifact>} artifacts */
const verifyReleaseFootprint = (footprint, artifacts) => {
  const boundArtifactBytes = artifacts.reduce(
    (total, artifact) => total + artifact.bytes,
    0,
  );
  const unmeasured = requireStrings(
    footprint.unmeasured,
    "Unmeasured release footprint",
    requiredUnmeasuredFootprint.length,
  ).toSorted();
  if (
    footprint.artifactCount !== artifacts.length ||
    footprint.boundArtifactBytes !== boundArtifactBytes ||
    footprint.combinedCeiling !== "not_accepted" ||
    footprint.status !== "measured_without_accepted_ceiling" ||
    unmeasured.length !== requiredUnmeasuredFootprint.length ||
    unmeasured.some(
      (value, index) => value !== requiredUnmeasuredFootprint[index],
    )
  ) {
    throw new Error("The release manifest footprint is invalid.");
  }
  return boundArtifactBytes;
};

/** @param {Record<string, unknown>} release */
const readReleaseQualification = (release) => {
  const missingEvidence = requireStrings(
    release.missingEvidence,
    "Missing release evidence",
    maximumReleaseEvidenceItems,
  );
  if (
    typeof release.qualified !== "boolean" ||
    release.qualified !== (missingEvidence.length === 0) ||
    release.qualified
  ) {
    throw new Error("The release manifest qualification is invalid.");
  }
  return { missingEvidence, qualified: release.qualified };
};

/** @param {Record<string, unknown>} application @param {ReadonlyArray<BoundArtifact>} artifacts */
const verifyReleaseApplication = (application, artifacts) => {
  requireString(application.name, "Release application name");
  requireString(application.version, "Release application version");
  const artifact = artifacts.find(({ role }) => role === "application");
  if (
    artifact === undefined ||
    application.path !== artifact.path ||
    application.sha256 !== artifact.sha256
  ) {
    throw new Error("The release manifest application identity is invalid.");
  }
};

/** @param {ReadonlyArray<NativeManifestArtifact>} entries @param {ReadonlyArray<string>} globalMissing */
const verifyNativeManifestEntrySet = (entries, globalMissing) => {
  const entryPaths = entries.flatMap(({ artifactPath, buildMetadataPath }) => [
    artifactPath,
    buildMetadataPath,
  ]);
  if (
    new Set(entryPaths).size !== entryPaths.length ||
    new Set(entries.map(({ targetTriple }) => targetTriple)).size !==
      entries.length
  ) {
    throw new Error("The native release manifest entries are ambiguous.");
  }
  if (
    entries.length === 0 &&
    !globalMissing.includes("qualified-native-process-host")
  ) {
    throw new Error("The release omits its missing native-host evidence.");
  }
};

/** @param {unknown} value @returns {NativeManifestArtifact} */
const parseNativeManifestArtifact = (value) => {
  if (!isObject(value) || typeof value.releaseQualified !== "boolean") {
    throw new TypeError("The native release manifest entry is invalid.");
  }
  const targetTriple = requireString(
    value.targetTriple,
    "Native target triple",
  );
  if (!targetTriplePattern.test(targetTriple)) {
    throw new TypeError("The native target triple is invalid.");
  }
  const missingReleaseEvidence = requireStrings(
    value.missingReleaseEvidence,
    "Missing native release evidence",
    maximumReleaseEvidenceItems,
  );
  if (value.releaseQualified === missingReleaseEvidence.length > 0) {
    throw new Error("Native release qualification evidence is inconsistent.");
  }
  return {
    artifactPath: requireString(value.artifactPath, "Native artifact path"),
    buildMetadataPath: requireString(
      value.buildMetadataPath,
      "Native build metadata path",
    ),
    missingReleaseEvidence,
    releaseQualified: value.releaseQualified,
    targetTriple,
  };
};

/** @param {NativeManifestArtifact} entry @param {ReadonlyArray<BoundArtifact>} artifacts */
const verifyNativeBoundArtifacts = (entry, artifacts) => {
  const nativeArtifact = artifacts.find(
    ({ path, role }) => role === "native-helper" && path === entry.artifactPath,
  );
  const buildMetadata = artifacts.find(
    ({ path, role }) =>
      role === "native-build-metadata" && path === entry.buildMetadataPath,
  );
  if (
    nativeArtifact === undefined ||
    buildMetadata === undefined ||
    basename(entry.artifactPath) !==
      nativeProcessHostBasename(entry.targetTriple)
  ) {
    throw new Error("The native release manifest binding is incomplete.");
  }
  return { buildMetadata, nativeArtifact };
};

/** @param {NativeManifestArtifact} entry @param {ReadonlyArray<BoundArtifact>} artifacts @param {string} repositoryRoot */
const verifyNativeBuildMetadata = (entry, artifacts, repositoryRoot) => {
  const bound = verifyNativeBoundArtifacts(entry, artifacts);
  const metadataPath = resolveWorkspacePath(
    repositoryRoot,
    bound.buildMetadata.path,
  );
  requireRegularFile(
    metadataPath,
    maximumBuildMetadataBytes,
    "Native build metadata",
  );
  /** @type {NativeBuildMetadataIdentity} */
  let metadata;
  try {
    metadata = parseNativeBuildMetadata(
      /** @type {unknown} */ (JSON.parse(readFileSync(metadataPath, "utf8"))),
    );
  } catch {
    throw new Error("The native build metadata binding is invalid.");
  }
  if (
    metadata.releaseQualified !== entry.releaseQualified ||
    metadata.targetTriple !== entry.targetTriple ||
    metadata.artifact.path !== entry.artifactPath ||
    metadata.artifact.bytes !== bound.nativeArtifact.bytes ||
    metadata.artifact.sha256 !== bound.nativeArtifact.sha256
  ) {
    throw new Error("The native build metadata binding is invalid.");
  }
  return { bound, metadata };
};

/** @param {Readonly<{ artifacts: ReadonlyArray<BoundArtifact>; globalMissing: ReadonlyArray<string>; repositoryRoot: string; value: ReadonlyArray<unknown> }>} input */
const readNativeManifestArtifacts = (input) => {
  const { artifacts, globalMissing, repositoryRoot, value } = input;
  if (value.length > maximumNativeArtifacts) {
    throw new Error("The release exceeds the native-artifact count bound.");
  }
  const entries = value.map(parseNativeManifestArtifact);
  verifyNativeManifestEntrySet(entries, globalMissing);
  return entries.map((entry) => {
    const { bound, metadata } = verifyNativeBuildMetadata(
      entry,
      artifacts,
      repositoryRoot,
    );
    if (
      entry.missingReleaseEvidence.some(
        (evidence) => !globalMissing.includes(evidence),
      )
    ) {
      throw new Error("The release qualification omits native evidence.");
    }
    return {
      ...entry,
      artifact: bound.nativeArtifact,
      buildMetadata: bound.buildMetadata,
      protocolVersion: metadata.protocolVersion,
      signingState: metadata.signingState,
      sourceRevision: metadata.sourceRevision,
    };
  });
};

/** @param {unknown} value @param {string} name @param {string} expected */
const hasProperty = (value, name, expected) =>
  Array.isArray(value) &&
  value.some(
    (property) =>
      isObject(property) &&
      property.name === name &&
      property.value === expected,
  );

/** @param {unknown} value @param {string} name @param {string} expected */
const hasExactProperty = (value, name, expected) => {
  if (!Array.isArray(value)) return false;
  const matching = value.filter(
    (property) => isObject(property) && property.name === name,
  );
  return (
    matching.length === 1 &&
    matching.every(
      (property) => isObject(property) && property.value === expected,
    )
  );
};

/** @param {unknown} value @param {string} name */
const hasNamedProperty = (value, name) =>
  Array.isArray(value) &&
  value.some(
    (property) =>
      isObject(property) && property.name === name && property.value !== "",
  );

/** @param {unknown} value @param {string} digest */
const hasDigest = (value, digest) =>
  Array.isArray(value) &&
  value.some(
    (hash) =>
      isObject(hash) && hash.alg === "SHA-256" && hash.content === digest,
  );

/** @param {Record<string, unknown>} component */
const isNativeSbomComponent = (component) =>
  component.type === "file" &&
  hasProperty(component.properties, "maia:source-kind", "workspace-native");

/** @param {Record<string, unknown>} component @param {VerifiedNativeManifestArtifact} entry */
const hasRequiredNativeProperties = (component, entry) => {
  const required = [
    "maia:compiler",
    "maia:compiler-flags",
    "maia:compiler-path",
    "maia:sdk-path",
    "maia:sdk-version",
    "maia:source-files",
    "maia:source-revision",
  ];
  return (
    hasProperty(
      component.properties,
      "maia:build-metadata",
      entry.buildMetadataPath,
    ) &&
    hasProperty(
      component.properties,
      "maia:release-qualified",
      String(entry.releaseQualified),
    ) &&
    hasExactProperty(
      component.properties,
      "maia:protocol-version",
      String(entry.protocolVersion),
    ) &&
    required.every((name) => hasNamedProperty(component.properties, name))
  );
};

/** @param {Record<string, unknown>} component @param {VerifiedNativeManifestArtifact} entry @param {BoundArtifact} artifact */
const verifyNativeSbomComponent = (component, entry, artifact) => {
  const expectedName = basename(entry.artifactPath);
  if (
    component.name !== expectedName ||
    !hasDigest(component.hashes, artifact.sha256) ||
    !hasProperty(
      component.properties,
      "maia:target-triple",
      entry.targetTriple,
    ) ||
    !hasRequiredNativeProperties(component, entry) ||
    !isObject(component.evidence) ||
    !Array.isArray(component.evidence.occurrences) ||
    !component.evidence.occurrences.some(
      (occurrence) =>
        isObject(occurrence) && occurrence.location === entry.artifactPath,
    )
  ) {
    throw new Error("The native SBOM component is incomplete.");
  }
};

/** @param {ReadonlyArray<unknown>} dependencies @param {string} reference @param {string} rootReference */
const verifySbomDependency = (dependencies, reference, rootReference) => {
  const linked = dependencies.some(
    (dependency) =>
      isObject(dependency) &&
      dependency.ref === rootReference &&
      Array.isArray(dependency.dependsOn) &&
      dependency.dependsOn.includes(reference),
  );
  if (!linked) throw new Error("The native SBOM dependency edge is missing.");
};

/** @param {string} path @returns {SbomContents} */
const readSbom = (path) => {
  const value = /** @type {unknown} */ (JSON.parse(readFileSync(path, "utf8")));
  if (
    !isObject(value) ||
    !Array.isArray(value.components) ||
    !Array.isArray(value.dependencies) ||
    !isObject(value.metadata) ||
    !isObject(value.metadata.component)
  ) {
    throw new Error("The release SBOM is invalid.");
  }
  return {
    components: value.components.filter(isObject),
    dependencies: value.dependencies,
    rootComponent: value.metadata.component,
    rootReference: requireString(
      value.metadata.component[bomReferenceField],
      "SBOM root reference",
    ),
  };
};

/** @param {SbomContents} sbom @param {ReadonlyArray<BoundArtifact>} artifacts */
const verifySbomRootIdentity = (sbom, artifacts) => {
  // The SBOM lists what the bundle holds, so it hashes the bundle.
  const application = ["application-main", "application"]
    .map((role) => artifacts.find((artifact) => artifact.role === role))
    .find((artifact) => artifact !== undefined);
  if (
    application === undefined ||
    sbom.rootComponent.type !== "application" ||
    !hasDigest(sbom.rootComponent.hashes, application.sha256)
  ) {
    throw new Error("The release SBOM root identity is invalid.");
  }
};

/** @param {Readonly<{ artifacts: ReadonlyArray<BoundArtifact>; component: Record<string, unknown>; entry: VerifiedNativeManifestArtifact; sbom: SbomContents }>} input */
const verifyNativeSbomEntry = (input) => {
  const artifact = verifyNativeBoundArtifacts(
    input.entry,
    input.artifacts,
  ).nativeArtifact;
  verifyNativeSbomComponent(input.component, input.entry, artifact);
  verifySbomDependency(
    input.sbom.dependencies,
    requireString(input.component[bomReferenceField], "Native SBOM reference"),
    input.sbom.rootReference,
  );
};

/** @param {ReadonlyArray<VerifiedNativeManifestArtifact>} entries @param {ReadonlyArray<BoundArtifact>} artifacts @param {string} repositoryRoot */
const verifyNativeSbom = (entries, artifacts, repositoryRoot) => {
  const sbom = artifacts.find(({ role }) => role === "sbom");
  if (sbom === undefined) throw new Error("The release SBOM is missing.");
  const sbomContents = readSbom(
    resolveWorkspacePath(repositoryRoot, sbom.path),
  );
  verifySbomRootIdentity(sbomContents, artifacts);
  const nativeComponents = sbomContents.components.filter(
    isNativeSbomComponent,
  );
  if (nativeComponents.length !== entries.length) {
    throw new Error("The native SBOM component set is incomplete.");
  }
  entries.forEach((entry) => {
    const component = nativeComponents.find(
      ({ name }) => name === basename(entry.artifactPath),
    );
    if (component === undefined)
      throw new Error("The native SBOM component is missing.");
    verifyNativeSbomEntry({
      artifacts,
      component,
      entry,
      sbom: sbomContents,
    });
  });
};

/** @param {ReadonlyArray<VerifiedNativeManifestArtifact>} entries @param {ReadonlyArray<BoundArtifact>} artifacts @param {string} repositoryRoot */
const verifyNativeNotices = (entries, artifacts, repositoryRoot) => {
  if (entries.length === 0) return;
  const notices = artifacts.find(({ role }) => role === "notices");
  if (notices === undefined)
    throw new Error("The release notices are missing.");
  const content = readFileSync(
    resolveWorkspacePath(repositoryRoot, notices.path),
    "utf8",
  );
  const nativeNoticeMarker = "\nNative artifact notices\n";
  const nativeNoticeIndex = content.indexOf(nativeNoticeMarker);
  const nativeContent =
    nativeNoticeIndex < 0 ? "" : content.slice(nativeNoticeIndex);
  if (
    nativeContent === "" ||
    !nativeContent.includes("\nSigning: missing_release_signature\n") ||
    !nativeContent.includes("\nCompiler/runtime notice: ") ||
    entries.some(
      (entry) =>
        !nativeContent.includes(
          `\nArtifact: ${entry.artifactPath}\nTarget: ${entry.targetTriple}\n`,
        ),
    )
  ) {
    throw new Error("The native release notices are incomplete.");
  }
};

/**
 * @param {string} manifestPath
 * @param {string} repositoryRoot
 */
export const verifyReleaseManifest = (manifestPath, repositoryRoot) => {
  const value = readReleaseManifestRoot(manifestPath);
  const artifacts = parseBoundArtifacts(value.artifacts);
  verifyBoundArtifacts(artifacts, repositoryRoot);
  const footprintBytes = verifyReleaseFootprint(value.footprint, artifacts);
  const release = readReleaseQualification(value.release);
  verifyReleaseApplication(value.application, artifacts);
  const nativeArtifacts = readNativeManifestArtifacts({
    artifacts,
    globalMissing: release.missingEvidence,
    repositoryRoot,
    value: value.nativeArtifacts,
  });
  verifyArtifactRoles(artifacts, nativeArtifacts.length);
  verifyNativeSbom(nativeArtifacts, artifacts, repositoryRoot);
  verifyNativeNotices(nativeArtifacts, artifacts, repositoryRoot);
  return {
    artifactCount: artifacts.length,
    boundArtifactBytes: footprintBytes,
    missingReleaseEvidence: release.missingEvidence,
    nativeArtifactCount: nativeArtifacts.length,
    nativeArtifacts,
    releaseQualified: release.qualified,
  };
};
