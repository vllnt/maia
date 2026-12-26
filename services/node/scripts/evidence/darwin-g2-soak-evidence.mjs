import { Buffer } from "node:buffer";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rm, unlink } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import process from "node:process";

/**
 * @typedef {import("node:fs/promises").FileHandle} FileHandle
 * @typedef {import("node:fs").Stats} FileStats
 */

export const darwinG2SoakEvidencePolicy = Object.freeze({
  directoryMode: 0o700,
  evidenceFileMode: 0o600,
  maximumEvidenceBytes: 1024 * 1024,
  maximumPendingMarkerBytes: 4096,
  maximumRetainedAttemptsPerSoak: 2,
  pendingSchemaVersion: "maia.darwin-g2-soak-attempt/v1",
});

const digestPattern = /^[0-9a-f]{64}$/u;
const revisionPattern = /^[0-9a-f]{40,64}$/u;
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const noFollow = constants.O_NOFOLLOW ?? 0;
const supportsUnixFileAuthority =
  process.platform === "darwin" || process.platform === "linux";

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {unknown} error */
const errorCode = (error) =>
  isObject(error) && typeof error.code === "string" ? error.code : undefined;

/** @param {string} message @param {unknown} [cause] */
const evidenceFailure = (message, cause) => {
  const error = new Error(message);
  if (cause instanceof Error) error.cause = cause;
  return error;
};

/** @param {FileStats} stats */
const hasUnexpectedOwner = (stats) =>
  supportsUnixFileAuthority &&
  typeof process.getuid === "function" &&
  stats.uid !== process.getuid();

/** @param {FileStats} stats @param {string} label */
const requireOwnedRegularFile = (stats, label) => {
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw evidenceFailure(`${label} is not a regular file.`);
  }
  if (stats.nlink !== 1) {
    throw evidenceFailure(`${label} has an unsafe link count.`);
  }
  if (
    supportsUnixFileAuthority &&
    ((stats.mode & 0o077) !== 0 || (stats.mode & 0o7000) !== 0)
  ) {
    throw evidenceFailure(`${label} has an unsafe mode.`);
  }
  if (hasUnexpectedOwner(stats)) {
    throw evidenceFailure(`${label} has an unexpected owner.`);
  }
};

/** @param {FileStats} stats */
const requireEvidenceDirectory = (stats) => {
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw evidenceFailure("The G2 evidence root is not a directory.");
  }
  if (supportsUnixFileAuthority && (stats.mode & 0o022) !== 0) {
    throw evidenceFailure("The G2 evidence root is group or world writable.");
  }
  if (hasUnexpectedOwner(stats)) {
    throw evidenceFailure("The G2 evidence root has an unexpected owner.");
  }
};

/** @param {string} path */
const ensureDirectoryComponent = async (path) => {
  try {
    requireEvidenceDirectory(await lstat(path));
    return;
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  await mkdir(path, { mode: darwinG2SoakEvidencePolicy.directoryMode });
  requireEvidenceDirectory(await lstat(path));
};

/** @param {string} authorityRoot @param {string} directory */
const ensureEvidenceDirectory = async (authorityRoot, directory) => {
  const root = resolve(authorityRoot);
  const target = resolve(directory);
  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    throw evidenceFailure("The G2 evidence root leaves its authority root.");
  }
  await ensureDirectoryComponent(root);
  const path = relative(root, target);
  const components = path === "" ? [] : path.split(sep);
  await components.reduce(
    (previous, component) =>
      previous.then(async (parent) => {
        const child = join(parent, component);
        await ensureDirectoryComponent(child);
        return child;
      }),
    Promise.resolve(root),
  );
};

/** @param {string} directory */
const syncDirectory = async (directory) => {
  const handle = await open(directory, constants.O_RDONLY);
  try {
    await handle.sync();
  } catch (error) {
    if (errorCode(error) !== "EINVAL") throw error;
  } finally {
    await handle.close();
  }
};

/** @param {FileHandle} handle @param {Buffer} bytes */
const writeAll = async (handle, bytes) => {
  const { bytesWritten } = await handle.write(bytes, 0, bytes.length, 0);
  if (bytesWritten !== bytes.length) {
    throw evidenceFailure("The G2 evidence write was incomplete.");
  }
};

/** @param {FileStats} observed @param {FileStats} opened @param {string} label */
const requireObservedIdentity = (observed, opened, label) => {
  requireOwnedRegularFile(opened, label);
  if (
    opened.dev !== observed.dev ||
    opened.ino !== observed.ino ||
    opened.size !== observed.size
  ) {
    throw evidenceFailure(`${label} changed during observation.`);
  }
};

/**
 * @param {Readonly<{
 *   afterRead: FileStats,
 *   content: string,
 *   label: string,
 *   named: FileStats,
 *   opened: FileStats,
 * }>} input
 */
const requireReadIdentity = ({ afterRead, content, label, named, opened }) => {
  if (
    Buffer.byteLength(content) !== opened.size ||
    afterRead.dev !== opened.dev ||
    afterRead.ino !== opened.ino ||
    afterRead.size !== opened.size ||
    named.dev !== opened.dev ||
    named.ino !== opened.ino
  ) {
    throw evidenceFailure(`${label} changed during read.`);
  }
};

/** @param {string} content @param {string} label @returns {unknown} */
const parseJson = (content, label) => {
  try {
    return /** @type {unknown} */ (JSON.parse(content));
  } catch (error) {
    throw evidenceFailure(`${label} is not valid JSON.`, error);
  }
};

/**
 * @param {string} path
 * @param {number} maximumBytes
 * @param {string} label
 */
const readOwnedJson = async (path, maximumBytes, label) => {
  const observed = await lstat(path);
  requireOwnedRegularFile(observed, label);
  if (observed.size < 2 || observed.size > maximumBytes) {
    throw evidenceFailure(`${label} has an invalid size.`);
  }
  const handle = await open(path, constants.O_RDONLY | noFollow);
  try {
    const opened = await handle.stat();
    requireObservedIdentity(observed, opened, label);
    const content = await handle.readFile({ encoding: "utf8" });
    requireReadIdentity({
      afterRead: await handle.stat(),
      content,
      label,
      named: await lstat(path),
      opened,
    });
    return parseJson(content, label);
  } finally {
    await handle.close();
  }
};

/** @param {unknown} value */
const requireIsoTimestamp = (value) => {
  if (
    typeof value !== "string" ||
    Number.isNaN(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  ) {
    throw new TypeError("The G2 evidence attempt timestamp is invalid.");
  }
  return value;
};

/**
 * @typedef {Record<string, unknown> & {
 *   applicationSha256: string,
 *   attemptId: string,
 *   helperSha256: string,
 *   sourceRevision: string,
 * }} ValidAttemptMarkerFields
 * @typedef {Readonly<{
 *   applicationSha256: string,
 *   attemptId: string,
 *   helperSha256: string,
 *   managerPid: number,
 *   schemaVersion: "maia.darwin-g2-soak-attempt/v1",
 *   soakSeconds: number,
 *   sourceRevision: string,
 *   startedAt: string,
 * }>} DarwinG2SoakAttemptMarker
 * @typedef {Readonly<{
 *   authorityRoot: string,
 *   directory: string,
 *   evidenceHandle: FileHandle,
 *   evidencePath: string,
 *   marker: DarwinG2SoakAttemptMarker,
 *   pendingPath: string,
 * }>} DarwinG2SoakEvidenceAttempt
 */

const attemptMarkerKeys = [
  "applicationSha256",
  "attemptId",
  "helperSha256",
  "managerPid",
  "schemaVersion",
  "soakSeconds",
  "sourceRevision",
  "startedAt",
].toSorted();

/** @param {Record<string, unknown>} value @returns {value is ValidAttemptMarkerFields} */
const hasValidAttemptMarkerFields = (value) =>
  value.schemaVersion === darwinG2SoakEvidencePolicy.pendingSchemaVersion &&
  typeof value.attemptId === "string" &&
  uuidPattern.test(value.attemptId) &&
  typeof value.applicationSha256 === "string" &&
  digestPattern.test(value.applicationSha256) &&
  typeof value.helperSha256 === "string" &&
  digestPattern.test(value.helperSha256) &&
  Number.isSafeInteger(value.managerPid) &&
  Number(value.managerPid) >= 1 &&
  Number.isSafeInteger(value.soakSeconds) &&
  Number(value.soakSeconds) >= 1 &&
  Number(value.soakSeconds) <= 3600 &&
  typeof value.sourceRevision === "string" &&
  revisionPattern.test(value.sourceRevision);

/** @param {unknown} value @returns {DarwinG2SoakAttemptMarker} */
const parseAttemptMarker = (value) => {
  if (
    !isObject(value) ||
    Object.keys(value).toSorted().join("\0") !== attemptMarkerKeys.join("\0") ||
    !hasValidAttemptMarkerFields(value)
  ) {
    throw new TypeError("The G2 evidence attempt marker is invalid.");
  }
  return Object.freeze({
    applicationSha256: value.applicationSha256,
    attemptId: value.attemptId,
    helperSha256: value.helperSha256,
    managerPid: Number(value.managerPid),
    schemaVersion: darwinG2SoakEvidencePolicy.pendingSchemaVersion,
    soakSeconds: Number(value.soakSeconds),
    sourceRevision: value.sourceRevision,
    startedAt: requireIsoTimestamp(value.startedAt),
  });
};

/** @param {DarwinG2SoakAttemptMarker} left @param {DarwinG2SoakAttemptMarker} right */
const sameAttempt = (left, right) =>
  left.applicationSha256 === right.applicationSha256 &&
  left.attemptId === right.attemptId &&
  left.helperSha256 === right.helperSha256 &&
  left.managerPid === right.managerPid &&
  left.schemaVersion === right.schemaVersion &&
  left.soakSeconds === right.soakSeconds &&
  left.sourceRevision === right.sourceRevision &&
  left.startedAt === right.startedAt;

/** @param {string} pendingPath */
const openPendingMarker = async (pendingPath) => {
  try {
    return await open(
      pendingPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow,
      darwinG2SoakEvidencePolicy.evidenceFileMode,
    );
  } catch (error) {
    if (errorCode(error) === "EEXIST") {
      throw evidenceFailure(
        "A G2 evidence attempt is already pending; reconcile it before retry.",
        error,
      );
    }
    throw error;
  }
};

/** @param {string} pendingPath @param {DarwinG2SoakAttemptMarker} marker */
const writePendingMarker = async (pendingPath, marker) => {
  const handle = await openPendingMarker(pendingPath);
  try {
    await writeAll(handle, Buffer.from(`${JSON.stringify(marker)}\n`, "utf8"));
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => false);
    await rm(pendingPath, { force: true });
    throw error;
  }
  await handle.close();
};

/** @param {string} directory @param {number} soakSeconds */
const requireRetentionCapacity = async (directory, soakSeconds) => {
  const prefix = `darwin-g2-soak-${String(soakSeconds)}s-`;
  const entries = await readdir(directory, { withFileTypes: true });
  const retained = entries.filter(
    (entry) =>
      entry.isFile() &&
      entry.name.startsWith(prefix) &&
      entry.name.endsWith(".json"),
  );
  if (
    retained.length >= darwinG2SoakEvidencePolicy.maximumRetainedAttemptsPerSoak
  ) {
    throw evidenceFailure(
      "The G2 evidence retention bound is full; reconcile and clean-build before retry.",
    );
  }
};

/** @param {string} authorityRoot @param {string} directory @param {DarwinG2SoakAttemptMarker} marker */
const evidenceAttemptPaths = (authorityRoot, directory, marker) => {
  const prefix = `darwin-g2-soak-${String(marker.soakSeconds)}s`;
  const evidencePath = join(directory, `${prefix}-${marker.attemptId}.json`);
  return {
    authorityRoot,
    directory,
    evidencePath,
    marker,
    pendingPath: join(directory, `${prefix}.pending`),
  };
};

/**
 * @param {Readonly<{
 *   applicationSha256: string,
 *   attemptId: string,
 *   authorityRoot: string,
 *   directory: string,
 *   helperSha256: string,
 *   managerPid: number,
 *   soakSeconds: number,
 *   sourceRevision: string,
 *   startedAt: string,
 * }>} input
 * @returns {Promise<DarwinG2SoakEvidenceAttempt>}
 */
export const beginDarwinG2SoakEvidenceAttempt = async (input) => {
  const marker = parseAttemptMarker({
    applicationSha256: input.applicationSha256,
    attemptId: input.attemptId,
    helperSha256: input.helperSha256,
    managerPid: input.managerPid,
    schemaVersion: darwinG2SoakEvidencePolicy.pendingSchemaVersion,
    soakSeconds: input.soakSeconds,
    sourceRevision: input.sourceRevision,
    startedAt: input.startedAt,
  });
  const attempt = evidenceAttemptPaths(
    input.authorityRoot,
    input.directory,
    marker,
  );
  await ensureEvidenceDirectory(input.authorityRoot, input.directory);
  await requireRetentionCapacity(input.directory, marker.soakSeconds);
  await writePendingMarker(attempt.pendingPath, marker);
  const evidenceHandle = await open(
    attempt.evidencePath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow,
    darwinG2SoakEvidencePolicy.evidenceFileMode,
  );
  await syncDirectory(input.directory);
  return Object.freeze({ ...attempt, evidenceHandle });
};

/** @param {DarwinG2SoakEvidenceAttempt} attempt */
const requirePendingAttempt = async (attempt) => {
  await ensureEvidenceDirectory(attempt.authorityRoot, attempt.directory);
  const value = await readOwnedJson(
    attempt.pendingPath,
    darwinG2SoakEvidencePolicy.maximumPendingMarkerBytes,
    "The G2 pending evidence marker",
  );
  const observed = parseAttemptMarker(value);
  if (!sameAttempt(observed, attempt.marker)) {
    throw evidenceFailure("The G2 pending evidence marker changed identity.");
  }
};

/** @param {DarwinG2SoakEvidenceAttempt} attempt @param {unknown} evidence */
const requireCompletedEvidence = (attempt, evidence) => {
  if (
    !isObject(evidence) ||
    evidence.schemaVersion !== "maia.darwin-g2-soak/v1" ||
    evidence.sourceRevision !== attempt.marker.sourceRevision ||
    !isObject(evidence.attempt) ||
    !sameAttempt(parseAttemptMarker(evidence.attempt), attempt.marker)
  ) {
    throw new TypeError("The completed G2 evidence identity is invalid.");
  }
  const expectedPhase =
    attempt.marker.soakSeconds === 3600 ? "qualified" : "diagnostic_passed";
  if (evidence.phase !== expectedPhase) {
    throw new TypeError("The completed G2 evidence phase is invalid.");
  }
};

/** @param {DarwinG2SoakEvidenceAttempt} attempt @param {Buffer} bytes */
const writeAttemptEvidence = async (attempt, bytes) => {
  await writeAll(attempt.evidenceHandle, bytes);
  await attempt.evidenceHandle.sync();
  await attempt.evidenceHandle.close();
};

/** @param {DarwinG2SoakEvidenceAttempt} attempt */
const commitEvidence = async (attempt) => {
  await requirePendingAttempt(attempt);
  await unlink(attempt.pendingPath);
  await syncDirectory(attempt.directory);
};

/**
 * @param {Readonly<{
 *   attempt: DarwinG2SoakEvidenceAttempt,
 *   evidence: unknown,
 * }>} input
 */
export const stageDarwinG2SoakEvidenceAttempt = async ({
  attempt,
  evidence,
}) => {
  try {
    await requirePendingAttempt(attempt);
    requireCompletedEvidence(attempt, evidence);
    const bytes = Buffer.from(`${JSON.stringify(evidence)}\n`, "utf8");
    if (bytes.length > darwinG2SoakEvidencePolicy.maximumEvidenceBytes) {
      throw new TypeError("The completed G2 evidence exceeds its byte limit.");
    }
    await writeAttemptEvidence(attempt, bytes);
  } catch (error) {
    await attempt.evidenceHandle.close().catch(() => false);
    throw error;
  }
};

/**
 * @param {Readonly<{
 *   attempt: DarwinG2SoakEvidenceAttempt,
 *   evidence: unknown,
 * }>} input
 */
export const completeDarwinG2SoakEvidenceAttempt = async (input) => {
  await stageDarwinG2SoakEvidenceAttempt(input);
  await commitEvidence(input.attempt);
  return verifyDarwinG2SoakEvidenceAttempt(input.attempt);
};

/** @param {DarwinG2SoakEvidenceAttempt} attempt */
const requireCompletedAttempt = async (attempt) => {
  await ensureEvidenceDirectory(attempt.authorityRoot, attempt.directory);
  try {
    await lstat(attempt.pendingPath);
    throw evidenceFailure(
      "The G2 evidence attempt is still pending and cannot be accepted.",
    );
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
};

/** @param {DarwinG2SoakEvidenceAttempt} attempt */
export const verifyDarwinG2SoakEvidenceAttempt = async (attempt) => {
  await requireCompletedAttempt(attempt);
  const value = await readOwnedJson(
    attempt.evidencePath,
    darwinG2SoakEvidencePolicy.maximumEvidenceBytes,
    "The retained G2 evidence",
  );
  try {
    requireCompletedEvidence(attempt, value);
  } catch (error) {
    throw evidenceFailure(
      "The retained G2 evidence has the wrong identity or phase.",
      error,
    );
  }
  return /** @type {Record<string, unknown>} */ (value);
};
