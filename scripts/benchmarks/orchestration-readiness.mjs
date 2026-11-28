import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

import {
  collectSourceIdentity,
  observeFileIdentity,
  observeHostIdentity,
} from "./equivalent-token-performance.mjs";
import {
  BENCHMARK_VERSION,
  decodeOrchestrationReadinessCatalog,
  decodeOrchestrationReadinessReport,
  REPORT_SCHEMA_VERSION,
  REQUIRED_LOCAL_ARTIFACT_SCHEMA_VERSION,
  REQUIRED_MAIA_VERSION,
  REQUIRED_NODE_VERSION,
  REQUIRED_ORCA_BUNDLE_IDENTIFIER,
  REQUIRED_ORCA_CATALOG_SCHEMA_VERSION,
  REQUIRED_ORCA_TEAM_IDENTIFIER,
  REQUIRED_ORCA_VERSION,
} from "./orchestration-readiness-schema.mjs";

const MAXIMUM_CAPTURE_BYTES = 2 * 1024 * 1024;
const MAXIMUM_MANIFEST_BYTES = 1024 * 1024;
const MAXIMUM_TARBALL_BYTES = 256 * 1024 * 1024;
const MAXIMUM_ARTIFACT_DIRECTORIES = 64;
const READ_ONLY_TIMEOUT_MS = 8000;

const catalogPath = new URL("orchestration-cases.json", import.meta.url);
const expectedCaseIds = ["B0", "B1", "B2", "B3", "B4", "B5", "B6", "B7"];
const expectedMaiaPackages = [
  { file: "maiaos-cli-0.1.0.tgz", id: "@maiaos/cli" },
  { file: "maiaos-local-ipc-0.1.0.tgz", id: "@maiaos/local-ipc" },
  { file: "maiaos-node-0.1.0.tgz", id: "@maiaos/node" },
  { file: "maiaos-protocol-0.1.0.tgz", id: "@maiaos/protocol" },
  { file: "maiaos-sdk-0.1.0.tgz", id: "@maiaos/sdk" },
];

export const READ_ONLY_REQUEST_KINDS = Object.freeze([
  "host-build",
  "host-model",
  "maia-catalog",
  "maia-status",
  "orca-catalog",
  "orca-codesign-display",
  "orca-codesign-verify",
  "orca-guide",
  "orca-plist",
  "orca-status",
]);

/** @typedef {{ readonly status: number | undefined; readonly stderr: string; readonly stdout: string }} ObservationResult */
/** @typedef {{ readonly kind: string; readonly path?: string; readonly topic?: string }} ObservationRequest */
/** @typedef {(request: ObservationRequest) => ObservationResult} Observer */
/** @typedef {{ readonly app: string; readonly asar: string; readonly cli: string; readonly electron: string; readonly info: string; readonly wrapper: string }} OrcaPaths */
/** @typedef {{ readonly availableAfter: string; readonly id: string; readonly outcome: string; readonly requiredMaiaFamilies: readonly string[]; readonly requiredOrcaCommands: readonly string[]; readonly requiresModel: boolean; readonly requiresRuntime: boolean }} ReadinessCase */
/** @typedef {{ readonly cases: readonly ReadinessCase[]; readonly maiaPackages: ReadonlyArray<{ readonly file: string; readonly id: string }> }} ReadinessCatalog */
/** @typedef {{ readonly id: string; readonly identity: { readonly status: string } }} FileObservation */
/** @typedef {{ readonly maiaFamilies: ReadonlySet<string>; readonly orcaCommands: ReadonlySet<string>; readonly qualificationEligible: boolean; readonly releaseExact: boolean; readonly runtimesReady: boolean }} ReadinessContext */
/** @typedef {{ readonly clock?: () => Date; readonly observe?: Observer; readonly orcaPaths?: Readonly<OrcaPaths>; readonly platform?: string; readonly root?: string }} ReadinessOptions */
/** @typedef {{ readonly reason: string; readonly status: "unavailable" }} UnavailableIdentity */

/** @param {string | Buffer} value */
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

/** @param {Buffer} value */
const sha512Integrity = (value) =>
  `sha512-${createHash("sha512").update(value).digest("base64")}`;

/** @param {string} reason @returns {UnavailableIdentity} */
const unavailable = (reason) => ({ reason, status: "unavailable" });

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {ReadinessCatalog} catalog */
const requireFrozenCatalog = (catalog) => {
  const ids = catalog.cases.map(({ id }) => id);
  if (JSON.stringify(ids) !== JSON.stringify(expectedCaseIds)) {
    throw new Error("The orchestration readiness case order has drifted.");
  }
  if (
    JSON.stringify(catalog.maiaPackages) !==
    JSON.stringify(expectedMaiaPackages)
  ) {
    throw new Error("The orchestration readiness package closure has drifted.");
  }
  return catalog;
};

/** @param {unknown} value @param {string} key */
const readString = (value, key) => {
  const field = isRecord(value) ? value[key] : undefined;
  return typeof field === "string" ? field : undefined;
};

/** @param {unknown} value @param {string} key */
const readBoolean = (value, key) => {
  const field = isRecord(value) ? value[key] : undefined;
  return typeof field === "boolean" ? field : undefined;
};

/** @param {unknown} value @param {string} key */
const readInteger = (value, key) => {
  const field = isRecord(value) ? value[key] : undefined;
  return Number.isSafeInteger(field)
    ? /** @type {number} */ (field)
    : undefined;
};

/** @param {string} input */
const parseJson = (input) => {
  try {
    return /** @type {unknown} */ (JSON.parse(input));
  } catch {
    return;
  }
};

/** @param {readonly string[]} argv */
export const parseOrchestrationReadinessArguments = (argv) => {
  if (argv.some((argument) => Buffer.byteLength(argument, "utf8") > 64)) {
    throw new Error("The readiness argument is too large.");
  }
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...argv],
    options: { json: { type: "boolean" } },
    strict: true,
  });
  if (positionals.length > 0 || values.json === false) {
    throw new Error("Usage: orchestration-readiness.mjs [--json]");
  }
  return Object.freeze({ json: true });
};

/** @param {string} command @param {readonly string[]} arguments_ */
const spawnReadOnly = (command, arguments_) => {
  const home = process.env.HOME;
  const result = spawnSync(command, [...arguments_], {
    encoding: "utf8",
    env: {
      ["HOME"]: home,
      ["LANG"]: "C",
      ["LC_ALL"]: "C",
      ["PATH"]: "/usr/bin:/bin:/usr/sbin:/sbin",
      ["USERPROFILE"]: home,
    },
    maxBuffer: MAXIMUM_CAPTURE_BYTES,
    shell: false,
    timeout: READ_ONLY_TIMEOUT_MS,
  });
  if (result.error !== undefined) {
    return /** @type {ObservationResult} */ ({
      status: undefined,
      stderr: result.error.message,
      stdout: "",
    });
  }
  return /** @type {ObservationResult} */ ({
    status: result.status,
    stderr: result.stderr,
    stdout: result.stdout,
  });
};

/** @param {ObservationRequest} request */
const requireRequestPath = (request) => {
  if (request.path === undefined || !isAbsolute(request.path)) {
    throw new Error(`${request.kind} requires an absolute path.`);
  }
  return request.path;
};

/** @param {ObservationRequest} request */
const requireGuideTopic = (request) => {
  if (request.topic !== "orca-cli" && request.topic !== "orchestration") {
    throw new Error("Only version-matched Orca benchmark guides are readable.");
  }
  return request.topic;
};

/** @type {ReadonlyMap<string, Observer>} */
const readOnlyObservers = new Map([
  ["host-build", () => spawnReadOnly("/usr/bin/sw_vers", ["-buildVersion"])],
  ["host-model", () => spawnReadOnly("/usr/sbin/sysctl", ["-n", "hw.model"])],
  [
    "maia-catalog",
    /** @param {ObservationRequest} request */
    (request) =>
      spawnReadOnly(process.execPath, [
        requireRequestPath(request),
        "help",
        "--json",
      ]),
  ],
  [
    "maia-status",
    /** @param {ObservationRequest} request */
    (request) =>
      spawnReadOnly(process.execPath, [
        requireRequestPath(request),
        "status",
        "--json",
      ]),
  ],
  [
    "orca-catalog",
    /** @param {ObservationRequest} request */
    (request) =>
      spawnReadOnly(requireRequestPath(request), ["agent-context", "--json"]),
  ],
  [
    "orca-codesign-display",
    /** @param {ObservationRequest} request */
    (request) =>
      spawnReadOnly("/usr/bin/codesign", [
        "-dv",
        "--verbose=4",
        requireRequestPath(request),
      ]),
  ],
  [
    "orca-codesign-verify",
    /** @param {ObservationRequest} request */
    (request) =>
      spawnReadOnly("/usr/bin/codesign", [
        "--verify",
        "--strict",
        requireRequestPath(request),
      ]),
  ],
  [
    "orca-guide",
    /** @param {ObservationRequest} request */
    (request) =>
      spawnReadOnly(requireRequestPath(request), [
        "skills",
        "get",
        requireGuideTopic(request),
        "--json",
      ]),
  ],
  [
    "orca-plist",
    /** @param {ObservationRequest} request */
    (request) =>
      spawnReadOnly("/usr/bin/plutil", [
        "-convert",
        "json",
        "-o",
        "-",
        requireRequestPath(request),
      ]),
  ],
  [
    "orca-status",
    /** @param {ObservationRequest} request */
    (request) =>
      spawnReadOnly(requireRequestPath(request), ["status", "--json"]),
  ],
]);

/** @type {Observer} */
export const observeReadOnlyRequest = (request) => {
  const observe = readOnlyObservers.get(request.kind);
  if (observe === undefined) {
    throw new Error(`Refusing non-read-only request kind ${request.kind}.`);
  }
  return observe(request);
};

export const defaultOrcaPaths = /** @type {Readonly<OrcaPaths>} */ (
  Object.freeze({
    app: "/Applications/Orca.app",
    asar: "/Applications/Orca.app/Contents/Resources/app.asar",
    cli: "/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/cli/index.js",
    electron: "/Applications/Orca.app/Contents/MacOS/Orca",
    info: "/Applications/Orca.app/Contents/Info.plist",
    wrapper: "/Applications/Orca.app/Contents/Resources/bin/orca",
  })
);

/** @param {string} path */
const isRegularDirectory = (path) => {
  const metadata = lstatSync(path, { throwIfNoEntry: false });
  return (
    metadata !== undefined &&
    !metadata.isSymbolicLink() &&
    metadata.isDirectory()
  );
};

/** @param {Readonly<OrcaPaths>} paths */
const orcaFiles = (paths) => [
  { id: "app-asar", identity: observeFileIdentity(paths.asar) },
  { id: "cli-js", identity: observeFileIdentity(paths.cli) },
  { id: "electron", identity: observeFileIdentity(paths.electron) },
  { id: "info-plist", identity: observeFileIdentity(paths.info) },
  { id: "wrapper", identity: observeFileIdentity(paths.wrapper) },
];

/** @param {readonly FileObservation[]} files */
const filesAreObserved = (files) =>
  files.every(({ identity }) => identity.status === "observed");

/** @param {readonly FileObservation[]} files */
const fileSetDigest = (files) =>
  sha256(JSON.stringify(files.map(({ id, identity }) => ({ id, identity }))));

/** @param {string} output @param {RegExp} expression */
const capture = (output, expression) => expression.exec(output)?.[1];

/** @param {string} output */
const parseSignatureFields = (output) => ({
  authority: capture(output, /^Authority=(.+)$/mu),
  cdHashSha256: capture(output, /^CandidateCDHashFull sha256=([0-9a-f]+)$/mu),
  identifier: capture(output, /^Identifier=(.+)$/mu),
  teamIdentifier: capture(output, /^TeamIdentifier=(.+)$/mu),
  timestamp: capture(output, /^Timestamp=(.+)$/mu),
});

/** @param {ObservationResult} display @param {ObservationResult} verify */
const signatureIdentity = (display, verify) => {
  const output = `${display.stdout}\n${display.stderr}`;
  const fields = parseSignatureFields(output);
  if (display.status !== 0 || Object.values(fields).includes(undefined)) {
    return unavailable("signature_identity_unavailable");
  }
  return {
    ...fields,
    hardenedRuntime: /flags=.*\(runtime\)/u.test(output),
    notarizationStapled: output.includes("Notarization Ticket=stapled"),
    status: "observed",
    verified: verify.status === 0,
  };
};

/** @param {ObservationResult} result @returns {{ readonly asarIntegritySha256: string; readonly bundleIdentifier: string; readonly bundleVersion: string; readonly shortVersion: string; readonly status: "observed" } | UnavailableIdentity} */
const parseOrcaPlistIdentity = (result) => {
  const plist = parseJson(result.stdout);
  const integrity = isRecord(plist) ? plist.ElectronAsarIntegrity : undefined;
  const asar = isRecord(integrity)
    ? integrity["Resources/app.asar"]
    : undefined;
  const fields = {
    asarIntegritySha256: readString(asar, "hash"),
    bundleIdentifier: readString(plist, "CFBundleIdentifier"),
    bundleVersion: readString(plist, "CFBundleVersion"),
    shortVersion: readString(plist, "CFBundleShortVersionString"),
  };
  if (result.status !== 0 || Object.values(fields).includes(undefined)) {
    return unavailable("orca_plist_invalid");
  }
  return {
    asarIntegritySha256: /** @type {string} */ (fields.asarIntegritySha256),
    bundleIdentifier: /** @type {string} */ (fields.bundleIdentifier),
    bundleVersion: /** @type {string} */ (fields.bundleVersion),
    shortVersion: /** @type {string} */ (fields.shortVersion),
    status: "observed",
  };
};

/** @param {{ readonly observe: Observer; readonly paths: Readonly<OrcaPaths> }} input */
const collectOrcaSignatureIdentity = (input) => {
  const verify = input.observe({
    kind: "orca-codesign-verify",
    path: input.paths.app,
  });
  const display = input.observe({
    kind: "orca-codesign-display",
    path: input.paths.app,
  });
  return signatureIdentity(display, verify);
};

/** @param {{ readonly paths: Readonly<OrcaPaths>; readonly platform?: string }} input */
const orcaBundleAvailability = (input) => {
  if ((input.platform ?? process.platform) !== "darwin") {
    return unavailable("platform_unsupported");
  }
  return isRegularDirectory(input.paths.app)
    ? undefined
    : unavailable("orca_bundle_unavailable");
};

/**
 * @param {{ readonly observe: Observer; readonly paths: Readonly<OrcaPaths>; readonly platform?: string }} input
 */
export const collectOrcaBundleIdentity = (input) => {
  const unavailableBundle = orcaBundleAvailability(input);
  if (unavailableBundle !== undefined) return unavailableBundle;
  const before = orcaFiles(input.paths);
  if (!filesAreObserved(before)) {
    return unavailable("orca_bundle_file_unavailable");
  }
  const plist = parseOrcaPlistIdentity(
    input.observe({ kind: "orca-plist", path: input.paths.info }),
  );
  if (plist.status !== "observed") return plist;
  const signature = collectOrcaSignatureIdentity(input);
  const after = orcaFiles(input.paths);
  if (fileSetDigest(before) !== fileSetDigest(after)) {
    return unavailable("orca_bundle_replaced_during_observation");
  }
  return {
    asarIntegritySha256: plist.asarIntegritySha256,
    bundleIdentifier: plist.bundleIdentifier,
    bundlePath: realpathSync(input.paths.app),
    bundleVersion: plist.bundleVersion,
    files: after,
    shortVersion: plist.shortVersion,
    signature,
    status: "observed",
  };
};

/** @param {unknown} parsed */
const parseOrcaCommands = (parsed) => {
  const rows = isRecord(parsed) ? parsed.commands : undefined;
  return Array.isArray(rows)
    ? rows.flatMap((row) => {
        const command = readString(row, "command");
        return command === undefined ? [] : [command];
      })
    : [];
};

/** @param {string} wrapper @param {Observer} observe */
export const collectOrcaCatalogIdentity = (wrapper, observe) => {
  const result = observe({ kind: "orca-catalog", path: wrapper });
  const parsed = parseJson(result.stdout);
  const commandCount = readInteger(parsed, "commandCount");
  const schemaVersion = readInteger(parsed, "schemaVersion");
  const commands = parseOrcaCommands(parsed);
  if (
    result.status !== 0 ||
    commandCount === undefined ||
    schemaVersion === undefined ||
    schemaVersion !== REQUIRED_ORCA_CATALOG_SCHEMA_VERSION ||
    commandCount !== commands.length ||
    commandCount < 1 ||
    commandCount > 1000 ||
    new Set(commands).size !== commands.length
  ) {
    return unavailable("orca_catalog_unavailable");
  }
  return {
    bytes: Buffer.byteLength(result.stdout, "utf8"),
    commandCount,
    commands,
    responseSha256: sha256(result.stdout),
    schemaVersion,
    status: "observed",
  };
};

/** @param {string} wrapper @param {string} topic @param {Observer} observe */
const collectOrcaGuideIdentity = (wrapper, topic, observe) => {
  const result = observe({ kind: "orca-guide", path: wrapper, topic });
  const bytes = Buffer.byteLength(result.stdout, "utf8");
  if (
    result.status !== 0 ||
    bytes < 1 ||
    bytes > MAXIMUM_CAPTURE_BYTES ||
    !isRecord(parseJson(result.stdout))
  ) {
    return;
  }
  return {
    bytes,
    name: topic,
    responseSha256: sha256(result.stdout),
    status: "observed",
  };
};

/** @param {string} wrapper @param {Observer} observe */
export const collectOrcaGuideIdentities = (wrapper, observe) => {
  const guides = ["orca-cli", "orchestration"].flatMap((topic) => {
    const identity = collectOrcaGuideIdentity(wrapper, topic, observe);
    return identity === undefined ? [] : [identity];
  });
  return guides.length === 2
    ? { guides, status: "observed" }
    : unavailable("orca_guide_unavailable");
};

/**
 * The availability of every usage below one `maia help --json` tree node: a
 * leaf states its own beside its `usage`, or each of its forms', and a group
 * its children's. A group's own status is a summary of them (HLS-1), not a
 * usage.
 * @param {unknown} node
 * @returns {string[]}
 */
const usageAvailabilities = (node) => {
  if (!isRecord(node)) return [];
  const forms = Array.isArray(node.forms) ? node.forms : [];
  const children = Array.isArray(node.children) ? node.children : [];
  const own =
    readString(node, "usage") === undefined
      ? undefined
      : readString(node, "availability");
  return [
    ...(own === undefined ? [] : [own]),
    ...forms.flatMap((form) => {
      const availability = readString(form, "availability");
      return availability === undefined ? [] : [availability];
    }),
    ...children.flatMap(usageAvailabilities),
  ];
};

/** @param {unknown} row */
const parseMaiaFamily = (row) => {
  const name = readString(row, "name");
  if (name === undefined) return;
  const availabilities = usageAvailabilities(row);
  return {
    candidateUsageCount: availabilities.filter(
      (availability) => availability === "source_implemented_candidate",
    ).length,
    implementedUsageCount: availabilities.filter(
      (availability) => availability === "implemented",
    ).length,
    name,
  };
};

/** @param {unknown[]} commands */
const parseMaiaFamilies = (commands) =>
  commands.flatMap((row) => {
    const family = parseMaiaFamily(row);
    return family === undefined ? [] : [family];
  });

/** @param {ObservationResult} observation @param {"maia" | "orca"} side */
export const classifyRuntimeStatus = (observation, side) => {
  const parsed = parseJson(observation.stdout);
  if (!isRecord(parsed)) return unavailable(`${side}_status_unavailable`);
  if (parsed.ok === false) {
    return unavailable(
      readString(parsed.error, "code") ?? `${side}_status_unavailable`,
    );
  }
  if (parsed.ok !== true || !isRecord(parsed.result)) {
    return unavailable(`${side}_status_unavailable`);
  }
  const runtime = side === "orca" ? parsed.result.runtime : parsed.result;
  const state =
    readString(runtime, "state") ??
    readString(runtime, "lifecycle") ??
    readString(parsed.result, "lifecycle") ??
    "ready";
  const reachable =
    side === "orca" ? readBoolean(runtime, "reachable") === true : true;
  const version =
    readString(runtime, "appVersion") ?? readString(parsed.result, "version");
  return {
    bytes: Buffer.byteLength(observation.stdout, "utf8"),
    reachable,
    responseSha256: sha256(observation.stdout),
    state,
    status: "observed",
    ...(version === undefined ? {} : { version }),
  };
};

/** @param {string} cli @param {Observer} observe */
export const collectMaiaCatalogIdentity = (cli, observe) => {
  const result = observe({ kind: "maia-catalog", path: cli });
  const response = parseJson(result.stdout);
  const document =
    isRecord(response) && response.ok === true ? response.result : undefined;
  const commands = isRecord(document) ? document.commands : undefined;
  if (!Array.isArray(commands)) {
    return unavailable("maia_catalog_unavailable");
  }
  const families = parseMaiaFamilies(commands);
  const registryDigest = readString(document, "registryDigest");
  const version = readString(document, "version");
  if (
    result.status !== 0 ||
    families.length !== commands.length ||
    registryDigest === undefined ||
    version === undefined
  ) {
    return unavailable("maia_catalog_unavailable");
  }
  return {
    bytes: Buffer.byteLength(result.stdout, "utf8"),
    families,
    registryDigest,
    responseSha256: sha256(result.stdout),
    status: "observed",
    version,
  };
};

/** @param {string} path @param {number} maximumBytes */
const readBoundedFile = (path, maximumBytes) => {
  const metadata = lstatSync(path, { throwIfNoEntry: false });
  if (
    metadata === undefined ||
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.size === 0 ||
    metadata.size > maximumBytes
  ) {
    return;
  }
  return readFileSync(path);
};

/** @param {string} parent @param {string} child */
const isInside = (parent, child) => {
  const path = relative(parent, child);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
};

/**
 * @param {string} directory
 * @param {ReadonlyMap<string, { readonly file: string; readonly id: string }>} expected
 * @param {unknown} entry
 */
const readReleasePackage = (directory, expected, entry) => {
  const id = readString(entry, "id");
  const file = readString(entry, "file");
  if (
    id === undefined ||
    file === undefined ||
    readString(entry, "version") !== REQUIRED_MAIA_VERSION ||
    expected.get(id)?.file !== file
  ) {
    return;
  }
  const artifact = readBoundedFile(
    join(directory, file),
    MAXIMUM_TARBALL_BYTES,
  );
  if (artifact === undefined) return;
  const artifactSha256 = sha256(artifact);
  const integrity = sha512Integrity(artifact);
  return artifactSha256 === readString(entry, "sha256") &&
    integrity === readString(entry, "integrity")
    ? {
        bytes: artifact.byteLength,
        file,
        id,
        integrity,
        sha256: artifactSha256,
        version: REQUIRED_MAIA_VERSION,
      }
    : undefined;
};

/**
 * @param {string} directory
 * @param {ReadonlyArray<{ readonly file: string; readonly id: string }>} expectedPackages
 * @param {unknown[]} rows
 */
const readReleasePackages = (directory, expectedPackages, rows) => {
  const expected = new Map(expectedPackages.map((entry) => [entry.id, entry]));
  return rows.flatMap((entry) => {
    const identity = readReleasePackage(directory, expected, entry);
    return identity === undefined ? [] : [identity];
  });
};

/** @param {Record<string, unknown>} manifest */
const readReleaseEvidence = (manifest) => {
  const evidence = isRecord(manifest.evidence) ? manifest.evidence : {};
  return {
    cleanHost: readBoolean(evidence, "cleanHost") === true,
    ordinaryProductComposition:
      readBoolean(evidence, "ordinaryProductComposition") === true,
    registryProvenance: readBoolean(evidence, "registryProvenance") === true,
  };
};

/** @param {{ readonly directory: string; readonly manifest: Record<string, unknown>; readonly manifestPath: string; readonly packages: readonly unknown[]; readonly sourceRevision: string | undefined }} input */
const releaseArtifactIdentity = (input) => {
  const revision = readString(input.manifest, "revision") ?? "unknown";
  return {
    directory: input.directory,
    evidence: readReleaseEvidence(input.manifest),
    manifest: observeFileIdentity(input.manifestPath),
    matchesSourceRevision:
      input.sourceRevision !== undefined && revision === input.sourceRevision,
    nodeVersion: readString(input.manifest, "nodeVersion") ?? "unknown",
    packages: input.packages,
    releaseQualified: readBoolean(input.manifest, "releaseQualified") === true,
    revision,
    schemaVersion: REQUIRED_LOCAL_ARTIFACT_SCHEMA_VERSION,
    status: "observed",
    version: REQUIRED_MAIA_VERSION,
  };
};

/** @param {unknown} manifest @returns {manifest is Record<string, unknown> & { packages: unknown[] }} */
const isExpectedReleaseManifest = (manifest) =>
  isRecord(manifest) &&
  Array.isArray(manifest.packages) &&
  readString(manifest, "version") === REQUIRED_MAIA_VERSION &&
  readString(manifest, "schemaVersion") ===
    REQUIRED_LOCAL_ARTIFACT_SCHEMA_VERSION;

/**
 * @param {string} directory
 * @param {ReadonlyArray<{ readonly file: string; readonly id: string }>} expectedPackages
 * @param {string | undefined} sourceRevision
 */
const readReleaseArtifactDirectory = (
  directory,
  expectedPackages,
  sourceRevision,
) => {
  const manifestPath = join(directory, "local-artifacts.json");
  const bytes = readBoundedFile(manifestPath, MAXIMUM_MANIFEST_BYTES);
  const manifest =
    bytes === undefined ? undefined : parseJson(bytes.toString("utf8"));
  if (!isExpectedReleaseManifest(manifest)) return;
  const packages = readReleasePackages(
    directory,
    expectedPackages,
    manifest.packages,
  );
  if (
    packages.length !== expectedPackages.length ||
    new Set(packages.map(({ id }) => id)).size !== expectedPackages.length
  ) {
    return;
  }
  return releaseArtifactIdentity({
    directory,
    manifest,
    manifestPath,
    packages,
    sourceRevision,
  });
};

/** @param {{ readonly entries: import("node:fs").Dirent<string>[]; readonly expectedPackages: ReadonlyArray<{ readonly file: string; readonly id: string }>; readonly parent: string; readonly realParent: string; readonly sourceRevision?: string }} input */
const collectReleaseCandidates = (input) =>
  input.entries
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
    .map((entry) => join(input.parent, entry.name))
    .filter((directory) => isInside(input.realParent, realpathSync(directory)))
    .toSorted((left, right) => right.localeCompare(left))
    .flatMap((directory) => {
      const identity = readReleaseArtifactDirectory(
        directory,
        input.expectedPackages,
        input.sourceRevision,
      );
      return identity === undefined ? [] : [identity];
    });

/**
 * @param {{ readonly expectedPackages: ReadonlyArray<{ readonly file: string; readonly id: string }>; readonly root: string; readonly sourceRevision?: string }} input
 */
export const collectReleaseArtifactIdentity = (input) => {
  const parent = resolve(input.root, ".artifacts", "npm-local");
  if (!isRegularDirectory(parent)) {
    return unavailable("stable_release_artifacts_unavailable");
  }
  const realParent = realpathSync(parent);
  const entries = readdirSync(parent, { withFileTypes: true });
  if (entries.length > MAXIMUM_ARTIFACT_DIRECTORIES) {
    return unavailable("artifact_directory_limit_exceeded");
  }
  const candidates = collectReleaseCandidates({
    entries,
    expectedPackages: input.expectedPackages,
    parent,
    realParent,
    ...(input.sourceRevision === undefined
      ? {}
      : { sourceRevision: input.sourceRevision }),
  });
  const matching = candidates.find(
    ({ matchesSourceRevision }) => matchesSourceRevision,
  );
  return (
    matching ??
    candidates[0] ??
    unavailable("stable_release_artifacts_unavailable")
  );
};

const emptyObservation = /** @type {ObservationResult} */ ({
  status: undefined,
  stderr: "",
  stdout: "",
});

/** @param {Observer} observe @param {string} kind */
const observeDarwinHostField = (observe, kind) =>
  process.platform === "darwin" ? observe({ kind }) : emptyObservation;

/** @param {ObservationResult} result @param {string} reason */
const hostField = (result, reason) =>
  result.status === 0 && result.stdout.trim() !== ""
    ? result.stdout.trim()
    : unavailable(reason);

/** @param {Observer} observe */
const completeHostIdentity = (observe) => {
  const host = observeHostIdentity("local-unqualified");
  return {
    arch: host.arch,
    cpuCount: host.cpuCount,
    cpuModel: host.cpuModel,
    hardwareModel: hostField(
      observeDarwinHostField(observe, "host-model"),
      "hardware_model_unavailable",
    ),
    memoryBytes: host.memoryBytes,
    osBuild: hostField(
      observeDarwinHostField(observe, "host-build"),
      "os_build_unavailable",
    ),
    osRelease: host.osRelease,
    platform: host.platform,
    referenceClass: host.referenceClass,
    status: "observed",
  };
};

/** @param {Observer} observe */
const collectHostIdentity = (observe) => {
  try {
    return completeHostIdentity(observe);
  } catch {
    return unavailable("host_identity_unavailable");
  }
};

/** @param {string} root */
const collectSource = (root) => {
  try {
    return { ...collectSourceIdentity(root), status: "observed" };
  } catch {
    return unavailable("source_identity_unavailable");
  }
};

/** @param {unknown} value @returns {value is Record<string, unknown> & { status: "observed" }} */
const isObserved = (value) => isRecord(value) && value.status === "observed";

/** @param {unknown} value */
const runtimeIsReady = (value) =>
  isObserved(value) &&
  readBoolean(value, "reachable") === true &&
  ["ready", "running"].includes(readString(value, "state") ?? "");

/** @param {unknown} release */
const releaseArtifactsAreExact = (release) =>
  isObserved(release) &&
  readBoolean(release, "matchesSourceRevision") === true &&
  readBoolean(release, "releaseQualified") === true &&
  readString(release, "nodeVersion") === REQUIRED_NODE_VERSION &&
  readString(release, "schemaVersion") ===
    REQUIRED_LOCAL_ARTIFACT_SCHEMA_VERSION &&
  isRecord(release.evidence) &&
  readBoolean(release.evidence, "cleanHost") === true &&
  readBoolean(release.evidence, "ordinaryProductComposition") === true &&
  readBoolean(release.evidence, "registryProvenance") === true;

/** @param {unknown} bundle */
const orcaBundleIsExact = (bundle) =>
  isObserved(bundle) &&
  readString(bundle, "shortVersion") === REQUIRED_ORCA_VERSION &&
  readString(bundle, "bundleVersion") === REQUIRED_ORCA_VERSION &&
  readString(bundle, "bundleIdentifier") === REQUIRED_ORCA_BUNDLE_IDENTIFIER &&
  isObserved(bundle.signature) &&
  readString(bundle.signature, "teamIdentifier") ===
    REQUIRED_ORCA_TEAM_IDENTIFIER &&
  readBoolean(bundle.signature, "verified") === true &&
  readBoolean(bundle.signature, "hardenedRuntime") === true &&
  readBoolean(bundle.signature, "notarizationStapled") === true;

/** @param {unknown} host */
const hostIsQualificationClass = (host) =>
  isObserved(host) &&
  readString(host, "referenceClass") !== "local-unqualified";

/** @param {unknown} source */
const sourceIsClean = (source) =>
  isObserved(source) && readString(source, "kind") === "clean";

/** @param {unknown} catalog */
const implementedMaiaFamilies = (catalog) => {
  const rows =
    isObserved(catalog) && Array.isArray(catalog.families)
      ? /** @type {unknown[]} */ (catalog.families)
      : [];
  return new Set(
    rows.flatMap((entry) => {
      const name = readString(entry, "name");
      const implementedUsageCount = readInteger(entry, "implementedUsageCount");
      return name !== undefined &&
        implementedUsageCount !== undefined &&
        implementedUsageCount > 0
        ? [name]
        : [];
    }),
  );
};

/** @param {unknown} catalog */
const observedOrcaCommands = (catalog) => {
  const commands =
    isObserved(catalog) && Array.isArray(catalog.commands)
      ? /** @type {unknown[]} */ (catalog.commands)
      : [];
  return new Set(commands.filter((command) => typeof command === "string"));
};

/** @param {{ readonly benchmarkCase: ReadinessCase; readonly missingMaia: readonly string[]; readonly missingOrca: readonly string[]; readonly reason: string; readonly status: string }} input */
const readinessCaseResult = (input) => ({
  availableAfter: input.benchmarkCase.availableAfter,
  id: input.benchmarkCase.id,
  missingMaiaFamilies: input.missingMaia,
  missingOrcaCommands: input.missingOrca,
  outcome: input.benchmarkCase.outcome,
  reason: input.reason,
  requiresModel: input.benchmarkCase.requiresModel,
  requiresRuntime: input.benchmarkCase.requiresRuntime,
  status: input.status,
});

/** @param {ReadinessCase} benchmarkCase @param {ReadinessContext} context */
const readinessBlockReason = (benchmarkCase, context) => {
  if (
    benchmarkCase.requiredMaiaFamilies.some(
      (family) => !context.maiaFamilies.has(family),
    )
  ) {
    return "maia_surface_unavailable";
  }
  if (
    benchmarkCase.requiredOrcaCommands.some(
      (command) => !context.orcaCommands.has(command),
    )
  ) {
    return "orca_surface_unavailable";
  }
  if (benchmarkCase.requiresRuntime && !context.runtimesReady) {
    return "runtime_unavailable";
  }
  return context.releaseExact
    ? undefined
    : "stable_release_artifacts_unavailable";
};

/** @param {ReadinessCase} benchmarkCase @param {ReadinessContext} context */
const readinessClassification = (benchmarkCase, context) => {
  if (benchmarkCase.id === "B0") {
    return context.qualificationEligible
      ? { reason: "identity_complete", status: "measurable" }
      : { reason: "identity_incomplete", status: "diagnostic" };
  }
  const blocked = readinessBlockReason(benchmarkCase, context);
  if (blocked !== undefined) {
    return { reason: blocked, status: "blocked" };
  }
  return context.qualificationEligible
    ? { reason: "preflight_complete", status: "measurable" }
    : {
        reason: "qualification_identity_incomplete",
        status: "diagnostic",
      };
};

/** @param {ReadinessCase} benchmarkCase @param {ReadinessContext} context */
const classifyReadinessCase = (benchmarkCase, context) => {
  const missingMaia = benchmarkCase.requiredMaiaFamilies.filter(
    (family) => !context.maiaFamilies.has(family),
  );
  const missingOrca = benchmarkCase.requiredOrcaCommands.filter(
    (command) => !context.orcaCommands.has(command),
  );
  return readinessCaseResult({
    benchmarkCase,
    missingMaia,
    missingOrca,
    ...readinessClassification(benchmarkCase, context),
  });
};

/**
 * @param {{ readonly catalog: ReadinessCatalog; readonly identity: Record<string, unknown>; readonly qualificationEligible: boolean }} input
 */
export const classifyReadinessCases = (input) => {
  const maia = /** @type {Record<string, unknown>} */ (input.identity.maia);
  const orca = /** @type {Record<string, unknown>} */ (input.identity.orca);
  const context = {
    maiaFamilies: implementedMaiaFamilies(maia.catalog),
    orcaCommands: observedOrcaCommands(orca.catalog),
    qualificationEligible: input.qualificationEligible,
    releaseExact: releaseArtifactsAreExact(maia.releaseArtifacts),
    runtimesReady: runtimeIsReady(maia.status) && runtimeIsReady(orca.status),
  };
  return input.catalog.cases.map((benchmarkCase) =>
    classifyReadinessCase(benchmarkCase, context),
  );
};

/** @param {boolean} available @param {string} cliPath @param {Observer} observe */
const collectMaiaStatusIdentity = (available, cliPath, observe) =>
  available
    ? classifyRuntimeStatus(
        observe({ kind: "maia-status", path: cliPath }),
        "maia",
      )
    : unavailable("maia_cli_unavailable");

/** @param {{ readonly catalog: ReadinessCatalog; readonly observe: Observer; readonly root: string; readonly sourceRevision: string | undefined }} input */
const collectMaiaIdentity = (input) => {
  const cliPath = resolve(input.root, "apps", "cli", "dist", "bin", "maia.mjs");
  const nodePath = resolve(
    input.root,
    "services",
    "node",
    "dist",
    "bin",
    "maia-node-main.mjs",
  );
  const cli = observeFileIdentity(cliPath);
  const available = cli.status === "observed";
  return {
    catalog: available
      ? collectMaiaCatalogIdentity(cliPath, input.observe)
      : unavailable("maia_cli_unavailable"),
    cli,
    node: observeFileIdentity(nodePath),
    nodeExecutable: observeFileIdentity(process.execPath),
    nodeRuntime: process.version,
    releaseArtifacts: collectReleaseArtifactIdentity({
      expectedPackages: input.catalog.maiaPackages,
      root: input.root,
      ...(input.sourceRevision === undefined
        ? {}
        : { sourceRevision: input.sourceRevision }),
    }),
    status: collectMaiaStatusIdentity(available, cliPath, input.observe),
  };
};

/** @param {string} reason */
const unavailableOrcaSurfaces = (reason) => ({
  catalog: unavailable(reason),
  guides: unavailable(reason),
  status: unavailable(reason),
});

/** @param {Readonly<OrcaPaths>} paths @param {Observer} observe */
const collectOrcaSurfaces = (paths, observe) => {
  const before = {
    id: "wrapper",
    identity: observeFileIdentity(paths.wrapper),
  };
  if (!filesAreObserved([before])) {
    return unavailableOrcaSurfaces("orca_bundle_unavailable");
  }
  const surfaces = {
    catalog: collectOrcaCatalogIdentity(paths.wrapper, observe),
    guides: collectOrcaGuideIdentities(paths.wrapper, observe),
    status: classifyRuntimeStatus(
      observe({ kind: "orca-status", path: paths.wrapper }),
      "orca",
    ),
  };
  const after = { id: "wrapper", identity: observeFileIdentity(paths.wrapper) };
  return fileSetDigest([before]) === fileSetDigest([after])
    ? surfaces
    : unavailableOrcaSurfaces("orca_wrapper_replaced_during_observation");
};

/** @param {Readonly<OrcaPaths>} paths @param {Observer} observe @param {string | undefined} platform */
const collectOrcaIdentity = (paths, observe, platform) => {
  const bundle = collectOrcaBundleIdentity({
    observe,
    paths,
    ...(platform === undefined ? {} : { platform }),
  });
  return {
    bundle,
    ...(isObserved(bundle)
      ? collectOrcaSurfaces(paths, observe)
      : unavailableOrcaSurfaces("orca_bundle_unavailable")),
  };
};

/** @param {{ readonly host: unknown; readonly maia: { readonly releaseArtifacts: unknown }; readonly orca: { readonly bundle: unknown; readonly catalog: unknown; readonly guides: unknown }; readonly source: unknown }} identity */
const identityIsQualificationEligible = (identity) =>
  process.version === REQUIRED_NODE_VERSION &&
  sourceIsClean(identity.source) &&
  hostIsQualificationClass(identity.host) &&
  releaseArtifactsAreExact(identity.maia.releaseArtifacts) &&
  orcaBundleIsExact(identity.orca.bundle) &&
  isObserved(identity.orca.catalog) &&
  isObserved(identity.orca.guides);

/** @param {ReadinessOptions} options @param {ReadinessCatalog} catalog */
const collectReadinessIdentity = (options, catalog) => {
  const root = options.root ?? repositoryRoot;
  const observe = options.observe ?? observeReadOnlyRequest;
  const source = collectSource(root);
  const sourceRevision = isObserved(source)
    ? readString(source, "revision")
    : undefined;
  return {
    host: collectHostIdentity(observe),
    maia: collectMaiaIdentity({ catalog, observe, root, sourceRevision }),
    orca: collectOrcaIdentity(
      options.orcaPaths ?? defaultOrcaPaths,
      observe,
      options.platform,
    ),
    source,
  };
};

/** @param {ReadinessOptions} [options] */
export const createOrchestrationReadinessReport = (options = {}) => {
  const root = options.root ?? repositoryRoot;
  const catalog = loadOrchestrationReadinessCatalog(root);
  const identity = collectReadinessIdentity(options, catalog);
  const qualificationEligible = identityIsQualificationEligible(identity);
  return decodeOrchestrationReadinessReport({
    benchmarkVersion: BENCHMARK_VERSION,
    capturedAt: (options.clock ?? (() => new Date()))().toISOString(),
    cases: classifyReadinessCases({
      catalog,
      identity,
      qualificationEligible,
    }),
    claim: "No performance winner is claimed.",
    effects: { modelCalls: 0, productMutations: 0, runtimeStarts: 0 },
    identity,
    mode: "inventory-dry-run",
    qualificationEligible,
    schemaVersion: REPORT_SCHEMA_VERSION,
    verdict: "diagnostic",
    winClaim: false,
  });
};

/** @param {string} [root] */
export const loadOrchestrationReadinessCatalog = (root) => {
  const path =
    root === undefined
      ? fileURLToPath(catalogPath)
      : join(root, "scripts", "benchmarks", "orchestration-cases.json");
  const bytes = readBoundedFile(resolve(path), MAXIMUM_MANIFEST_BYTES);
  if (bytes === undefined) {
    throw new Error("The orchestration readiness catalog is unavailable.");
  }
  const parsed = parseJson(bytes.toString("utf8"));
  return requireFrozenCatalog(decodeOrchestrationReadinessCatalog(parsed));
};

/** @param {readonly string[]} argv */
export const runOrchestrationReadinessCli = (argv) => {
  parseOrchestrationReadinessArguments(argv);
  const report = createOrchestrationReadinessReport();
  process.stdout.write(`${JSON.stringify(report)}\n`);
};

if (isDirectRun(import.meta.url)) {
  try {
    runOrchestrationReadinessCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
