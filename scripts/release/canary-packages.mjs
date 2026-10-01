import console from "node:console";
import { createHash } from "node:crypto";
import {
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import process from "node:process";
import { isDeepStrictEqual, parseArgs, TextDecoder } from "node:util";
import { gunzipSync } from "node:zlib";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

/**
 * @typedef {Record<string, unknown>} JsonObject
 * @typedef {Readonly<{ directory: string; id: string }>} PublicNpmPackage
 * @typedef {Readonly<Record<string, string | undefined>>} CanaryEnvironment
 * @typedef {Readonly<{ body?: import("node:buffer").Buffer; mode: number; path: string; size: number; type: "directory" | "file" }>} TarEntry
 * @typedef {{ entries: TarEntry[]; entryByPath: Map<string, TarEntry>; label: string; nextPath: string | undefined; offset: number; rawEntries: number; tar: import("node:buffer").Buffer; terminated: boolean }} TarState
 * @typedef {Readonly<{ body: import("node:buffer").Buffer; header: import("node:buffer").Buffer; headerPath: string; paddedEnd: number; size: number; type: string }>} RawTarEntry
 */

export const CANARY_BASE_VERSION = "0.1.0";
export const STABLE_NPM_VERSION = "0.1.0";
export const REQUIRED_NODE_VERSION = "24.19.0";
export const REQUIRED_PNPM_VERSION = "11.20.0";

/** @type {ReadonlyArray<PublicNpmPackage>} */
export const PUBLIC_NPM_PACKAGES = Object.freeze([
  Object.freeze({ directory: "packages/local-ipc", id: "@maiaos/local-ipc" }),
  Object.freeze({ directory: "packages/protocol", id: "@maiaos/protocol" }),
  Object.freeze({ directory: "packages/telemetry", id: "@maiaos/telemetry" }),
  Object.freeze({ directory: "packages/sdk", id: "@maiaos/sdk" }),
  Object.freeze({ directory: "services/node", id: "@maiaos/node" }),
  Object.freeze({ directory: "apps/cli", id: "@maiaos/cli" }),
]);
const agentNpmPackage = Object.freeze({
  directory: "packages/agent",
  id: "@maiaos/agent",
});
export const CANARY_PACKAGES = Object.freeze(
  PUBLIC_NPM_PACKAGES.flatMap((entry) => {
    if (entry.id === "@maiaos/local-ipc") return [];
    return entry.id === "@maiaos/node" ? [agentNpmPackage, entry] : [entry];
  }),
);

const dependencyFields = Object.freeze([
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
]);
const lifecycleScripts = new Set([
  "dependencies",
  "install",
  "postpack",
  "postdependencies",
  "postprepare",
  "postinstall",
  "postpublish",
  "preinstall",
  "predependencies",
  "prepack",
  "preprepare",
  "prepublish",
  "prepublishOnly",
  "prepare",
  "publish",
]);
const canaryVersionPattern =
  /^0\.1\.0-canary\.(?:[1-9][0-9]*|[0-9a-f]{7}\.(?:manual|[1-9][0-9]*)\.[1-9][0-9]*)$/u;
const sourceVersionPattern = /^0\.0\.0$/u;
const unsafeDependencyPattern = /^(?:file|link|workspace):/u;
const maximumManifestBytes = 64 * 1024;
const maximumMarkdownBytes = 256 * 1024;
const maximumTarballBytes = 256 * 1024 * 1024;
const maximumTarEntries = 4096;
const maximumUncompressedTarBytes = 256 * 1024 * 1024;
const packageIds = new Set(
  [...PUBLIC_NPM_PACKAGES, ...CANARY_PACKAGES].map(({ id }) => id),
);
const sensitiveMarkdownPatterns = Object.freeze([
  Object.freeze({
    label: "an absolute user-home path",
    pattern:
      /(?:\/Users\/[^/\r\n]+|\/home\/[^/\r\n]+|[A-Za-z]:\\Users\\[^\\\r\n]+)/u,
  }),
  Object.freeze({
    label: "an npm access token",
    pattern: /\bnpm_[A-Za-z0-9]{20,}\b/u,
  }),
  Object.freeze({
    label: "a GitHub access token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/u,
  }),
  Object.freeze({
    label: "a Slack access token",
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/u,
  }),
  Object.freeze({
    label: "a Google API key",
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/u,
  }),
  Object.freeze({
    label: "a live Stripe key",
    pattern: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/u,
  }),
  Object.freeze({
    label: "an AWS access key",
    pattern: /\bAKIA[0-9A-Z]{16}\b/u,
  }),
  Object.freeze({
    label: "a private key",
    pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/u,
  }),
  Object.freeze({
    label: "npm authentication configuration",
    pattern: /_authToken\s*=/u,
  }),
  Object.freeze({
    label: "a one-time npm authentication URL",
    pattern: /npmjs\.com\/auth\/cli\/[0-9a-f-]{36}/u,
  }),
  Object.freeze({
    label: "an email address",
    pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/iu,
  }),
  Object.freeze({
    label: "URL-embedded credentials",
    pattern: /https?:\/\/[^/\s:@]+:[^/\s@]+@/u,
  }),
]);

/** @param {string} markdown @param {string} label */
export const assertPublicMarkdown = (markdown, label) => {
  const sensitive = sensitiveMarkdownPatterns.find(({ pattern }) =>
    pattern.test(markdown),
  );
  if (sensitive !== undefined) {
    throw new Error(`${label} contains ${sensitive.label}.`);
  }
};

/** @param {unknown} value @returns {value is JsonObject} */
const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {unknown} value @param {string} label @returns {JsonObject} */
const requireObject = (value, label) => {
  if (!isObject(value)) throw new TypeError(`${label} must be an object.`);
  return value;
};

/** @param {unknown} value @param {string} label @returns {string} */
const requireString = (value, label) => {
  if (typeof value !== "string" || value === "") {
    throw new TypeError(`${label} must be a non-empty string.`);
  }
  return value;
};

/** @param {string} path @returns {JsonObject} */
const readJsonObject = (path) => {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new TypeError(`${path} must be a regular file.`);
  }
  if (stat.size <= 0 || stat.size > maximumManifestBytes) {
    throw new RangeError(`${path} exceeds the package manifest bounds.`);
  }
  const parsed = /** @type {unknown} */ (
    JSON.parse(readFileSync(path, "utf8"))
  );
  return requireObject(parsed, path);
};

/** @param {string} path @param {JsonObject} value */
const writeJsonAtomically = (path, value) => {
  const temporaryPath = `${path}.maia-npm-${String(process.pid)}`;
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(value, undefined, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o644,
    });
    renameSync(temporaryPath, path);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
};

/** @param {JsonObject} manifest @param {string} expectedId @param {string} path */
const assertManifestIdentity = (manifest, expectedId, path) => {
  if (manifest.name !== expectedId) {
    throw new TypeError(`${path} must declare ${expectedId}.`);
  }
  const sourceVersion = requireString(
    manifest.version,
    `${expectedId} version`,
  );
  if (!sourceVersionPattern.test(sourceVersion)) {
    throw new TypeError(`${expectedId} must remain on the 0.0.0 source line.`);
  }
  const engines = requireObject(manifest.engines, `${expectedId} engines`);
  if (engines.node !== REQUIRED_NODE_VERSION) {
    throw new TypeError(
      `${expectedId} must require Node ${REQUIRED_NODE_VERSION}.`,
    );
  }
  const publishConfig = requireObject(
    manifest.publishConfig,
    `${expectedId} publishConfig`,
  );
  if (publishConfig.access !== "public") {
    throw new TypeError(
      `${expectedId} must retain explicit public npm access.`,
    );
  }
};

/** @param {JsonObject} manifest @param {string} version @param {string} expectedId */
const rewriteMaiaDependencies = (manifest, version, expectedId) => {
  dependencyFields.forEach((field) => {
    if (manifest[field] === undefined) return;
    const dependencies = requireObject(
      manifest[field],
      `${expectedId} ${field}`,
    );
    Object.keys(dependencies).forEach((dependency) => {
      if (!dependency.startsWith("@maiaos/")) return;
      if (!packageIds.has(dependency)) {
        throw new TypeError(
          `${expectedId} references unknown package ${dependency}.`,
        );
      }
      dependencies[dependency] = version;
    });
  });
};

/** @param {JsonObject} manifest @param {string} label */
const assertNoLifecycleScripts = (manifest, label) => {
  const scripts =
    manifest.scripts === undefined
      ? {}
      : requireObject(manifest.scripts, `${label} scripts`);
  Object.keys(scripts).forEach((name) => {
    if (lifecycleScripts.has(name)) {
      throw new TypeError(`${label} contains lifecycle script ${name}.`);
    }
  });
};

/** @param {CanaryEnvironment} environment */
export const canaryVersionFromEnvironment = (environment) => {
  const sha = environment.MAIA_NPM_CANARY_SOURCE_SHA ?? environment.GITHUB_SHA;
  const runNumber = environment.GITHUB_RUN_NUMBER;
  const runAttempt = environment.GITHUB_RUN_ATTEMPT;
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/u.test(sha)) {
    throw new TypeError(
      "The canary source SHA must be a full lowercase Git commit SHA.",
    );
  }
  if (typeof runNumber !== "string" || !/^[1-9][0-9]*$/u.test(runNumber)) {
    throw new TypeError("GITHUB_RUN_NUMBER must be a positive integer.");
  }
  if (typeof runAttempt !== "string" || !/^[1-9][0-9]*$/u.test(runAttempt)) {
    throw new TypeError("GITHUB_RUN_ATTEMPT must be a positive integer.");
  }
  return `${CANARY_BASE_VERSION}-canary.${sha.slice(0, 7)}.${runNumber}.${runAttempt}`;
};

/** @param {JsonObject} rootManifest */
const assertRootManifest = (rootManifest) => {
  if (
    rootManifest.private !== true ||
    rootManifest.packageManager !== `pnpm@${REQUIRED_PNPM_VERSION}`
  ) {
    throw new TypeError(
      "The root must stay private and pin the required pnpm version.",
    );
  }
};

/** @param {{ entry: PublicNpmPackage; root: string; version: string }} input */
const planNpmPackage = ({ entry, root, version }) => {
  const manifestPath = join(root, entry.directory, "package.json");
  const manifest = readJsonObject(manifestPath);
  assertManifestIdentity(manifest, entry.id, manifestPath);
  assertNoLifecycleScripts(manifest, entry.id);
  const sourceVersion = requireString(manifest.version, `${entry.id} version`);
  manifest.version = version;
  rewriteMaiaDependencies(manifest, version, entry.id);
  return { ...entry, manifest, manifestPath, sourceVersion, version };
};

/** @param {{ packages: ReadonlyArray<PublicNpmPackage>; root: string; version: string }} input */
const prepareExactNpmPackages = ({ packages, root, version }) => {
  const absoluteRoot = resolve(root);
  assertRootManifest(readJsonObject(join(absoluteRoot, "package.json")));
  const planned = packages.map((entry) =>
    planNpmPackage({ entry, root: absoluteRoot, version }),
  );
  if (new Set(planned.map(({ sourceVersion }) => sourceVersion)).size !== 1) {
    throw new TypeError("The public package source versions must match.");
  }
  planned.forEach(({ manifest, manifestPath }) => {
    writeJsonAtomically(manifestPath, manifest);
  });
  return Object.freeze(
    planned.map(({ directory, id }) =>
      Object.freeze({ directory, id, version }),
    ),
  );
};

/** @param {{ root: string; version: string }} input */
export const prepareNpmPackages = ({ root, version }) => {
  if (!canaryVersionPattern.test(version)) {
    throw new TypeError(`Invalid Maia npm canary version: ${version}`);
  }
  return prepareExactNpmPackages({
    packages: CANARY_PACKAGES,
    root,
    version,
  });
};

/** @param {{ root: string; version?: string }} input */
export const prepareStableNpmPackages = ({
  root,
  version = STABLE_NPM_VERSION,
}) => {
  if (version !== STABLE_NPM_VERSION) {
    throw new TypeError(`Invalid Maia stable npm version: ${version}`);
  }
  return prepareExactNpmPackages({
    packages: PUBLIC_NPM_PACKAGES,
    root,
    version,
  });
};

/** @param {{ root: string; version: string }} input */
export const prepareCanaryPackages = ({ root, version }) => {
  if (!canaryVersionPattern.test(version)) {
    throw new TypeError(`Invalid Maia canary version: ${version}`);
  }
  return prepareNpmPackages({ root, version });
};

/** @param {string} tarballPath */
const assertTarballFile = (tarballPath) => {
  const stat = lstatSync(tarballPath);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.size <= 0 ||
    stat.size > maximumTarballBytes
  ) {
    throw new TypeError(
      `${basename(tarballPath)} must be a bounded regular file.`,
    );
  }
};

/** @param {import("node:buffer").Buffer} header @param {{ length: number; start: number }} bounds */
const readTarString = (header, bounds) => {
  const { length, start } = bounds;
  const bytes = header.subarray(start, start + length);
  const terminator = bytes.indexOf(0);
  return bytes
    .subarray(0, terminator < 0 ? bytes.length : terminator)
    .toString("utf8");
};

/** @param {import("node:buffer").Buffer} header @param {{ label: string; length: number; start: number }} input */
const readTarNumber = (header, input) => {
  const { label, length, start } = input;
  const field = header.subarray(start, start + length);
  if ((field[0] ?? 0) >= 0x80) {
    throw new TypeError(`${label} uses an unsupported binary tar number.`);
  }
  const value = field.toString("ascii").replaceAll("\0", "").trim();
  if (value === "") return 0;
  if (!/^[0-7]+$/u.test(value)) {
    throw new TypeError(`${label} has an invalid tar number.`);
  }
  const parsed = Number.parseInt(value, 8);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new RangeError(`${label} exceeds the tar number bound.`);
  }
  return parsed;
};

/** @param {import("node:buffer").Buffer} header @param {string} label */
const assertTarChecksum = (header, label) => {
  const expected = readTarNumber(header, {
    label: `${label} checksum`,
    length: 8,
    start: 148,
  });
  const observed = header.reduce(
    (sum, byte, index) => sum + (index >= 148 && index < 156 ? 0x20 : byte),
    0,
  );
  if (observed !== expected) {
    throw new TypeError(`${label} has an invalid tar checksum.`);
  }
};

/** @param {string} path @param {string} label */
const assertSafeArchivePath = (path, label) => {
  if (
    path === "" ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("//") ||
    path
      .split("/")
      .some((component) => component === "." || component === "..") ||
    (path !== "package" && !path.startsWith("package/"))
  ) {
    throw new TypeError(`${label} contains an unsafe archive path ${path}.`);
  }
};

const allowedPaxFields = new Set(["atime", "ctime", "mtime", "path"]);

/** @param {{ body: import("node:buffer").Buffer; label: string; offset: number; path: string | undefined; records: number }} state @returns {string | undefined} */
const parsePaxRecord = (state) => {
  if (state.offset === state.body.length) return state.path;
  if (state.records >= 64) {
    throw new RangeError(`${state.label} has too many PAX records.`);
  }
  const space = state.body.indexOf(0x20, state.offset);
  if (space < 0)
    throw new TypeError(`${state.label} has malformed PAX metadata.`);
  const lengthText = state.body.subarray(state.offset, space).toString("ascii");
  const length = /^[1-9][0-9]*$/u.test(lengthText) ? Number(lengthText) : 0;
  const end = state.offset + length;
  if (
    !Number.isSafeInteger(length) ||
    length === 0 ||
    end > state.body.length
  ) {
    throw new TypeError(`${state.label} has malformed PAX metadata.`);
  }
  return retainPaxRecord(state, space, end);
};

/** @param {{ body: import("node:buffer").Buffer; label: string; offset: number; path: string | undefined; records: number }} state @param {number} space @param {number} end @returns {string | undefined} */
const retainPaxRecord = (state, space, end) => {
  if (state.body[end - 1] !== 10) {
    throw new TypeError(`${state.label} has malformed PAX metadata.`);
  }
  const record = state.body.subarray(space + 1, end - 1).toString("utf8");
  const separator = record.indexOf("=");
  const key = separator > 0 ? record.slice(0, separator) : "";
  if (!allowedPaxFields.has(key)) {
    throw new TypeError(`${state.label} has unsupported PAX metadata ${key}.`);
  }
  return parsePaxRecord({
    ...state,
    offset: end,
    path: key === "path" ? record.slice(separator + 1) : state.path,
    records: state.records + 1,
  });
};

/** @param {import("node:buffer").Buffer} body @param {string} label */
const parsePaxPath = (body, label) =>
  parsePaxRecord({ body, label, offset: 0, path: undefined, records: 0 });

/** @param {TarState} state @param {import("node:buffer").Buffer} header */
const readRawTarEntry = (state, header) => {
  assertTarChecksum(header, state.label);
  const size = readTarNumber(header, {
    label: `${state.label} size`,
    length: 12,
    start: 124,
  });
  const bodyStart = state.offset + 512;
  const bodyEnd = bodyStart + size;
  const paddedEnd = bodyStart + Math.ceil(size / 512) * 512;
  assertTarBodyBounds(state, bodyEnd, paddedEnd);
  const typeByte = header[156] ?? 0;
  const rawName = readTarString(header, { length: 100, start: 0 });
  const prefix = readTarString(header, { length: 155, start: 345 });
  return Object.freeze({
    body: state.tar.subarray(bodyStart, bodyEnd),
    header,
    headerPath: prefix === "" ? rawName : `${prefix}/${rawName}`,
    paddedEnd,
    size,
    type: typeByte === 0 ? "0" : String.fromCodePoint(typeByte),
  });
};

/** @param {TarState} state @param {number} bodyEnd @param {number} paddedEnd */
const assertTarBodyBounds = (state, bodyEnd, paddedEnd) => {
  if (bodyEnd > state.tar.length || paddedEnd > state.tar.length) {
    throw new RangeError(`${state.label} contains a truncated tar entry.`);
  }
  if (state.tar.subarray(bodyEnd, paddedEnd).some((byte) => byte !== 0)) {
    throw new TypeError(`${state.label} contains non-zero tar padding.`);
  }
};

/** @param {TarState} state @param {RawTarEntry} raw */
const consumeMetadataEntry = (state, raw) => {
  if (raw.type === "x") {
    state.nextPath = parsePaxPath(raw.body, state.label) ?? state.nextPath;
    return true;
  }
  if (raw.type !== "L") return false;
  const terminator = raw.body.indexOf(0);
  state.nextPath = raw.body
    .subarray(0, terminator < 0 ? raw.body.length : terminator)
    .toString("utf8");
  return true;
};

/** @param {TarState} state @param {RawTarEntry} raw @returns {TarEntry} */
const makeTarEntry = (state, raw) => {
  const unresolvedPath = state.nextPath ?? raw.headerPath;
  state.nextPath = undefined;
  const path =
    raw.type === "5" && unresolvedPath.endsWith("/")
      ? unresolvedPath.slice(0, -1)
      : unresolvedPath;
  assertSafeArchivePath(path, state.label);
  const type = tarEntryType(raw.type, state.label);
  const mode =
    readTarNumber(raw.header, {
      label: `${state.label} mode`,
      length: 8,
      start: 100,
    }) & 0o7777;
  assertTarEntryMode({ label: state.label, mode, path, size: raw.size, type });
  return Object.freeze({
    body: type === "file" ? raw.body : undefined,
    mode,
    path,
    size: raw.size,
    type,
  });
};

/** @param {string} rawType @param {string} label @returns {"directory" | "file"} */
const tarEntryType = (rawType, label) => {
  if (rawType === "5") return "directory";
  if (rawType === "0") return "file";
  throw new TypeError(
    `${label} contains unsupported tar entry type ${rawType}.`,
  );
};

/** @param {{ label: string; mode: number; path: string; size: number; type: "directory" | "file" }} input */
const assertTarEntryMode = ({ label, mode, path, size, type }) => {
  const allowed =
    (type === "directory" && mode === 0o755) ||
    (type === "file" && (mode === 0o644 || mode === 0o755));
  if (!allowed) {
    throw new TypeError(
      `${label} contains unsafe mode ${mode.toString(8)} for ${path}.`,
    );
  }
  if (type === "directory" && size !== 0) {
    throw new TypeError(`${label} contains a non-empty directory entry.`);
  }
};

/** @param {TarState} state @param {TarEntry} entry */
const retainTarEntry = (state, entry) => {
  if (state.entryByPath.has(entry.path)) {
    throw new TypeError(
      `${state.label} contains duplicate archive path ${entry.path}.`,
    );
  }
  if (state.entries.length >= maximumTarEntries) {
    throw new RangeError(`${state.label} contains too many tar entries.`);
  }
  state.entries.push(entry);
  state.entryByPath.set(entry.path, entry);
};

/** @param {TarState} state */
const consumeTarEntry = (state) => {
  if (state.offset + 512 > state.tar.length) return;
  const header = state.tar.subarray(state.offset, state.offset + 512);
  if (header.every((byte) => byte === 0)) {
    assertTarTerminator(state);
    state.terminated = true;
    return;
  }
  if (state.rawEntries >= maximumTarEntries) {
    throw new RangeError(`${state.label} contains too many tar entries.`);
  }
  state.rawEntries += 1;
  const raw = readRawTarEntry(state, header);
  state.offset = raw.paddedEnd;
  if (!consumeMetadataEntry(state, raw)) {
    retainTarEntry(state, makeTarEntry(state, raw));
  }
  consumeTarEntry(state);
};

/** @param {TarState} state */
const assertTarTerminator = (state) => {
  if (
    state.offset + 1024 > state.tar.length ||
    state.tar.subarray(state.offset).some((byte) => byte !== 0)
  ) {
    throw new TypeError(
      `${state.label} contains bytes after the tar terminator.`,
    );
  }
};

/** @param {import("node:buffer").Buffer} tar @param {string} label */
const readTarArchive = (tar, label) => {
  const state = /** @type {TarState} */ ({
    entries: [],
    entryByPath: new Map(),
    label,
    nextPath: undefined,
    offset: 0,
    rawEntries: 0,
    tar,
    terminated: false,
  });
  consumeTarEntry(state);
  if (state.nextPath !== undefined || !state.terminated) {
    throw new TypeError(`${label} has an incomplete tar archive.`);
  }
  return Object.freeze(state.entries);
};

/** @param {readonly TarEntry[]} entries @param {string} label */
const readPackedManifest = (entries, label) => {
  const entry = entries.find(({ path }) => path === "package/package.json");
  if (entry?.type !== "file" || entry.body === undefined) {
    throw new TypeError(`${label} has no regular package manifest.`);
  }
  if (entry.size <= 0 || entry.size > maximumManifestBytes) {
    throw new RangeError(`${label} has an oversized manifest.`);
  }
  return requireObject(
    /** @type {unknown} */ (JSON.parse(entry.body.toString("utf8"))),
    label,
  );
};

/** @param {readonly TarEntry[]} entries */
const tarArchiveIdentity = (entries) => {
  const inventory = entries.map(({ mode, path, size, type }) => ({
    mode,
    path,
    size,
    type,
  }));
  return Object.freeze({
    entryCount: inventory.length,
    inventorySha256: createHash("sha256")
      .update(JSON.stringify(inventory))
      .digest("hex"),
  });
};

/** @param {string} tarballPath */
export const inspectNpmTarball = (tarballPath) => {
  assertTarballFile(tarballPath);
  const label = basename(tarballPath);
  let tar;
  try {
    tar = gunzipSync(readFileSync(tarballPath), {
      maxOutputLength: maximumUncompressedTarBytes,
    });
  } catch (error) {
    throw new Error(`Could not decompress ${label}.`, { cause: error });
  }
  const entries = readTarArchive(tar, label);
  return Object.freeze({
    archive: tarArchiveIdentity(entries),
    entries,
    manifest: readPackedManifest(entries, label),
  });
};

/** @param {{ dependency: string; specifier: string; tarballName: string; version: string }} input */
const assertPackedDependency = ({
  dependency,
  specifier,
  tarballName,
  version,
}) => {
  if (unsafeDependencyPattern.test(specifier)) {
    throw new TypeError(
      `${tarballName} contains local dependency ${dependency}.`,
    );
  }
  if (dependency.startsWith("@maiaos/") && !packageIds.has(dependency)) {
    throw new TypeError(
      `${tarballName} references unknown package ${dependency}.`,
    );
  }
  if (dependency.startsWith("@maiaos/") && specifier !== version) {
    throw new TypeError(
      `${tarballName} does not pin ${dependency} to its package version.`,
    );
  }
};

/** @param {{ manifest: JsonObject; tarballName: string; version: string }} input */
const assertPackedDependencies = ({ manifest, tarballName, version }) => {
  dependencyFields.forEach((field) => {
    const dependencies =
      manifest[field] === undefined
        ? {}
        : requireObject(manifest[field], `${tarballName} ${field}`);
    Object.entries(dependencies).forEach(([dependency, value]) => {
      assertPackedDependency({
        dependency,
        specifier: requireString(value, `${tarballName} ${dependency}`),
        tarballName,
        version,
      });
    });
  });
};

const mainEntryPoint = Object.freeze({
  default: "./dist/index.js",
  import: "./dist/index.js",
  types: "./dist/index.d.ts",
});
/** @param {string} path */
const protocolEntryPoint = (path) =>
  Object.freeze({
    default: `./dist/${path}.js`,
    import: `./dist/${path}.js`,
    types: `./dist/${path}.d.ts`,
  });
const protocolEntryPoints = Object.freeze(
  Object.fromEntries([
    [".", mainEntryPoint],
    ["./agent-definition", protocolEntryPoint("agent/definition")],
    ["./feature-registry", protocolEntryPoint("feature/feature-registry")],
    ["./node-profile", protocolEntryPoint("local-node/node-profile")],
    ["./voice-orchestrator", protocolEntryPoint("voice/voice-orchestrator")],
    ["./voice-pi-relay", protocolEntryPoint("voice/voice-pi-relay")],
    [
      "./execution-candidate",
      protocolEntryPoint("execution/execution-candidate"),
    ],
    [
      "./invocation-context-candidate",
      protocolEntryPoint("invocation-context/invocation-context-candidate"),
    ],
  ]),
);
const telemetryEntryPoints = Object.freeze(
  Object.fromEntries([
    [".", { import: "./dist/index.js", types: "./dist/index.d.ts" }],
    [
      "./node",
      { import: "./dist/node/index.js", types: "./dist/node/index.d.ts" },
    ],
  ]),
);
const sdkEntryPoints = Object.freeze(
  Object.fromEntries([
    [".", mainEntryPoint],
    ["./node", protocolEntryPoint("node/index")],
    [
      "./voice-orchestrator",
      protocolEntryPoint("voice/voice-orchestrator-contract"),
    ],
    ["./voice-pi-relay", protocolEntryPoint("voice/voice-pi-relay-contract")],
  ]),
);
const agentEntryPoints = Object.freeze(
  Object.fromEntries([
    [
      ".",
      {
        import: "./dist/index.js",
        types: "./dist/index.d.ts",
      },
    ],
    ["./managed-worker", "./dist/managed-worker/main.js"],
    [
      "./managed-worker/operation-channel",
      {
        import: "./dist/managed-worker/operation-channel.js",
        types: "./dist/managed-worker/operation-channel.d.ts",
      },
    ],
    [
      "./managed-worker/protocol",
      {
        import: "./dist/managed-worker/protocol.js",
        types: "./dist/managed-worker/protocol.d.ts",
      },
    ],
  ]),
);

/** @param {string} id @returns {{ bin?: Record<string, string>; exports?: Record<string, unknown> }} */
const expectedPackedEntryPoints = (id) => {
  if (id === "@maiaos/protocol") return { exports: protocolEntryPoints };
  if (id === "@maiaos/telemetry") return { exports: telemetryEntryPoints };
  if (id === "@maiaos/sdk") return { exports: sdkEntryPoints };
  if (id === "@maiaos/agent") {
    return {
      bin: Object.fromEntries([
        ["maia-agent-worker", "./dist/managed-worker/main.js"],
      ]),
      exports: agentEntryPoints,
    };
  }
  // The Node package ships its executable and no library export.
  if (id === "@maiaos/node") {
    return {
      bin: Object.fromEntries([["maia-node", "./dist/bin/maia-node.mjs"]]),
    };
  }
  let bin;
  if (id === "@maiaos/cli") {
    bin = { maia: "./dist/bin/maia.mjs" };
  }
  return {
    ...(bin === undefined ? {} : { bin }),
    exports: Object.fromEntries([[".", mainEntryPoint]]),
  };
};

/** @param {{ expectedId: string; manifest: JsonObject; tarballName: string; version: string }} input */
const assertPackedManifest = ({
  expectedId,
  manifest,
  tarballName,
  version,
}) => {
  if (manifest.name !== expectedId || manifest.version !== version) {
    throw new TypeError(`${tarballName} has the wrong package identity.`);
  }
  const engines = requireObject(manifest.engines, `${tarballName} engines`);
  const publishConfig = requireObject(
    manifest.publishConfig,
    `${tarballName} publishConfig`,
  );
  if (engines.node !== REQUIRED_NODE_VERSION) {
    throw new TypeError(`${tarballName} has the wrong Node requirement.`);
  }
  if (publishConfig.access !== "public") {
    throw new TypeError(`${tarballName} does not declare public npm access.`);
  }
  assertPackedEntryPoints({ expectedId, manifest, tarballName });
  assertNoLifecycleScripts(manifest, tarballName);
  assertPackedDependencies({ manifest, tarballName, version });
};

/** @param {{ expectedId: string; manifest: JsonObject; tarballName: string }} input */
const assertPackedEntryPoints = ({ expectedId, manifest, tarballName }) => {
  const expectedEntryPoints = expectedPackedEntryPoints(expectedId);
  if (
    !isDeepStrictEqual(manifest.exports, expectedEntryPoints.exports) ||
    !isDeepStrictEqual(manifest.bin, expectedEntryPoints.bin)
  ) {
    throw new TypeError(
      `${tarballName} has the wrong exports or bin contract.`,
    );
  }
};

/** @param {unknown} value @returns {string[]} */
const declaredPackageTargets = (value) => {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(declaredPackageTargets);
  if (!isObject(value)) return [];
  return Object.values(value).flatMap(declaredPackageTargets);
};

/** @param {{ entries: readonly TarEntry[]; expectedId: string; manifest: JsonObject; tarballName: string }} input */
const assertPackedArchive = ({
  entries,
  expectedId,
  manifest,
  tarballName,
}) => {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  assertPackedArchivePaths(entries, expectedId, tarballName);
  assertPackedDocumentation(entries, tarballName);
  const targets = requiredPackedTargets(manifest, expectedId);
  const binTargets = executablePackedTargets(manifest, expectedId);
  targets.forEach((target) => {
    assertPackedTarget({ binTargets, byPath, tarballName, target });
  });
};

/** @param {readonly TarEntry[]} entries @param {string} expectedId @param {string} tarballName */
const assertPackedArchivePaths = (entries, expectedId, tarballName) => {
  const allowGuidance = expectedId === "@maiaos/cli";
  const distribution =
    expectedId === "@maiaos/node" ? "package/dist/bin" : "package/dist";
  entries.forEach(({ path }) => {
    const allowed =
      path === "package" ||
      path === "package/package.json" ||
      path === "package/README.md" ||
      path === "package/dist" ||
      path === distribution ||
      path.startsWith(`${distribution}/`) ||
      (allowGuidance &&
        (path === "package/guidance" || path.startsWith("package/guidance/")));
    if (!allowed) {
      throw new TypeError(`${tarballName} contains unexpected path ${path}.`);
    }
  });
};

/** @param {TarEntry} entry @param {string} tarballName */
const decodePackedMarkdown = (entry, tarballName) => {
  if (entry.type !== "file" || entry.body === undefined) {
    throw new TypeError(
      `${tarballName} has non-regular Markdown ${entry.path}.`,
    );
  }
  if (entry.size <= 0 || entry.size > maximumMarkdownBytes) {
    throw new RangeError(
      `${tarballName} has invalid Markdown size at ${entry.path}.`,
    );
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(entry.body);
  } catch (error) {
    throw new TypeError(
      `${tarballName} has non-UTF-8 Markdown ${entry.path}.`,
      {
        cause: error,
      },
    );
  }
};

/** @param {readonly TarEntry[]} entries @param {string} tarballName */
const assertPackedDocumentation = (entries, tarballName) => {
  const markdown = entries.filter(
    ({ path }) => path === "package/README.md" || path.endsWith(".md"),
  );
  if (!markdown.some(({ path }) => path === "package/README.md")) {
    throw new TypeError(`${tarballName} has no regular package README.`);
  }
  markdown.forEach((entry) => {
    assertPublicMarkdown(
      decodePackedMarkdown(entry, tarballName),
      `${tarballName} ${entry.path}`,
    );
  });
};

/** @param {JsonObject} manifest @param {string} expectedId */
const requiredPackedTargets = (manifest, expectedId) => {
  const targets = [
    "./package.json",
    "./README.md",
    ...declaredPackageTargets(manifest.exports),
    ...declaredPackageTargets(manifest.bin),
  ];
  if (expectedId === "@maiaos/node") {
    targets.push("./dist/bin/maia-process-host-darwin-arm64");
  }
  if (expectedId === "@maiaos/cli") {
    targets.push(
      "./guidance/maia-cli/SKILL.md",
      "./guidance/maia-orchestration/SKILL.md",
    );
  }
  return targets;
};

/** @param {JsonObject} manifest @param {string} expectedId */
const executablePackedTargets = (manifest, expectedId) => {
  const binTargets = new Set(declaredPackageTargets(manifest.bin));
  if (expectedId === "@maiaos/node") {
    binTargets.add("./dist/bin/maia-process-host-darwin-arm64");
  }
  return binTargets;
};

/** @param {{ binTargets: ReadonlySet<string>; byPath: ReadonlyMap<string, TarEntry>; tarballName: string; target: string }} input */
const assertPackedTarget = ({ binTargets, byPath, tarballName, target }) => {
  if (!target.startsWith("./")) {
    throw new TypeError(`${tarballName} declares an unsafe package target.`);
  }
  const path = `package/${target.slice(2)}`;
  const entry = byPath.get(path);
  if (entry?.type !== "file") {
    throw new TypeError(`${tarballName} is missing required file ${path}.`);
  }
  if (binTargets.has(target) && entry.mode !== 0o755) {
    throw new TypeError(`${tarballName} executable ${path} is not mode 755.`);
  }
};

/** @param {{ directory: string; packages: ReadonlyArray<PublicNpmPackage>; version: string }} input */
const verifyExactNpmTarballs = ({ directory, packages, version }) => {
  const absoluteDirectory = resolve(directory);
  const observed = readdirSync(absoluteDirectory)
    .filter((name) => name.endsWith(".tgz"))
    .toSorted();
  if (observed.length !== packages.length) {
    throw new Error(`Expected ${String(packages.length)} npm tarballs.`);
  }
  return Object.freeze(
    packages.map(({ id }) =>
      verifyExactNpmTarball({
        absoluteDirectory,
        id,
        observed,
        version,
      }),
    ),
  );
};

/** @param {{ absoluteDirectory: string; id: string; observed: readonly string[]; version: string }} input */
const verifyExactNpmTarball = ({
  absoluteDirectory,
  id,
  observed,
  version,
}) => {
  const file = `${id.slice(1).replace("/", "-")}-${version}.tgz`;
  if (!observed.includes(file)) throw new Error(`Missing npm tarball ${file}.`);
  const inspected = inspectNpmTarball(join(absoluteDirectory, file));
  const { archive, entries, manifest } = inspected;
  assertPackedManifest({
    expectedId: id,
    manifest,
    tarballName: file,
    version,
  });
  assertPackedArchive({ entries, expectedId: id, manifest, tarballName: file });
  return Object.freeze({ archive, file, id, version });
};

/** @param {{ directory: string; version: string }} input */
export const verifyNpmTarballs = ({ directory, version }) => {
  if (!canaryVersionPattern.test(version)) {
    throw new TypeError(`Invalid Maia npm canary version: ${version}`);
  }
  return verifyExactNpmTarballs({
    directory,
    packages: CANARY_PACKAGES,
    version,
  });
};

/** @param {{ directory: string; version?: string }} input */
export const verifyStableNpmTarballs = ({
  directory,
  version = STABLE_NPM_VERSION,
}) => {
  if (version !== STABLE_NPM_VERSION) {
    throw new TypeError(`Invalid Maia stable npm version: ${version}`);
  }
  return verifyExactNpmTarballs({
    directory,
    packages: PUBLIC_NPM_PACKAGES,
    version,
  });
};

/** @param {{ directory: string; version: string }} input */
export const verifyCanaryTarballs = ({ directory, version }) => {
  if (!canaryVersionPattern.test(version)) {
    throw new TypeError(`Invalid Maia canary version: ${version}`);
  }
  return verifyNpmTarballs({ directory, version });
};

/** @param {string | undefined} root */
const runPrepare = (root) => {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.CI !== "true") {
    throw new Error("Canary manifest preparation is restricted to CI.");
  }
  const version = canaryVersionFromEnvironment(process.env);
  const packages = prepareCanaryPackages({
    root: root ?? repositoryRoot,
    version,
  });
  console.log(JSON.stringify({ packages, version }));
};

/** @param {string | undefined} directory @param {string | undefined} version */
const runVerify = (directory, version) => {
  if (directory === undefined || version === undefined) {
    throw new Error("verify requires --directory and --version.");
  }
  const packages = verifyCanaryTarballs({ directory, version });
  console.log(JSON.stringify({ packages, version }));
};

const runCli = () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      directory: { type: "string" },
      root: { type: "string" },
      version: { type: "string" },
    },
  });
  if (positionals[0] === "prepare") {
    runPrepare(values.root);
    return;
  }
  if (positionals[0] === "verify") {
    runVerify(values.directory, values.version);
    return;
  }
  throw new Error("Expected prepare or verify.");
};

if (isDirectRun(import.meta.url)) runCli();
