import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { repositoryRoot } from "../dev/environment.mjs";

/** @param {string} value */
const foldCase = (value) => value.toLocaleLowerCase("en-US");

/** @param {string} path */
const pathSegments = (path) =>
  path.split(sep).filter((segment) => segment.length > 0);

/** @param {string} path */
const hasDarwinG2Token = (path) =>
  foldCase(path).includes("darwin-g2") ||
  pathSegments(path).some((segment) => foldCase(segment) === "darwin-g2");

/** @param {string} path @returns {string | undefined} */
const longestExistingPath = (path) => {
  if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) {
    return path;
  }
  const parent = dirname(path);
  if (parent === path) return;
  return longestExistingPath(parent);
};

/** @param {string} path */
export const realExistingPath = (path) => {
  const existing = longestExistingPath(path);
  if (existing === undefined) return;
  try {
    return realpathSync(existing);
  } catch {
    return;
  }
};

/** @param {string} path */
const exactExistingRealPath = (path) => {
  if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return;
  try {
    return realpathSync(path);
  } catch {
    return;
  }
};

/** @param {string} evidenceRoot */
const realEvidenceDirectory = (evidenceRoot) => {
  if (lstatSync(evidenceRoot, { throwIfNoEntry: false }) === undefined) {
    return;
  }
  try {
    return realpathSync(evidenceRoot);
  } catch {
    return;
  }
};

/** @param {string} inner @param {string} outer */
export const isCaseFoldedInside = (inner, outer) => {
  const foldedInner = foldCase(inner);
  const foldedOuter = foldCase(outer);
  return (
    foldedInner === foldedOuter ||
    foldedInner.startsWith(`${foldedOuter}${sep}`)
  );
};

/** @param {string} relativePath */
const isLexicalG2EvidencePath = (relativePath) => {
  const folded = foldCase(relativePath);
  return (
    folded.split(sep).includes("evidence") &&
    folded.includes(foldCase(join("services", "node", "dist")))
  );
};

const sealedG2EvidenceError = () =>
  new Error("Refusing to write into sealed G2 evidence.");

/** @param {boolean} sealed */
const refuseIfSealed = (sealed) => {
  if (sealed) throw sealedG2EvidenceError();
};

/** @param {string} resolved @param {string} evidenceRoot */
const refuseRealG2Escape = (resolved, evidenceRoot) => {
  const realOutput = realExistingPath(resolved);
  const realEvidence = realEvidenceDirectory(evidenceRoot);
  refuseIfSealed(realOutput !== undefined && hasDarwinG2Token(realOutput));
  refuseIfSealed(
    realOutput !== undefined &&
      realEvidence !== undefined &&
      isCaseFoldedInside(realOutput, realEvidence),
  );
  const realParent = realExistingPath(dirname(resolved));
  refuseIfSealed(
    realEvidence !== undefined &&
      realParent !== undefined &&
      isCaseFoldedInside(realParent, realEvidence),
  );
  refuseIfSealed(
    lstatSync(resolved, { throwIfNoEntry: false })?.isSymbolicLink() === true,
  );
};

/**
 * @param {string} outputPath
 * @param {{
 *   readonly evidenceRoot?: string;
 *   readonly root?: string;
 * }} [options]
 */
export const assertSafeOutputPath = (outputPath, options) => {
  const root = options?.root ?? repositoryRoot;
  const evidenceRoot =
    options?.evidenceRoot ?? join(root, "services", "node", "dist", "evidence");
  const resolved = resolve(outputPath);
  refuseIfSealed(hasDarwinG2Token(resolved));
  refuseIfSealed(isLexicalG2EvidencePath(relative(root, resolved)));
  refuseRealG2Escape(resolved, evidenceRoot);
};

/** @param {string} value */
export const requireAbsolutePath = (value) => {
  if (!isAbsolute(value)) {
    throw new Error("fixture_invalid");
  }
};

/** @param {string} root */
const forbiddenFixturePrefixes = (root) => [
  resolve(homedir(), ".maia"),
  resolve(root),
  resolve(homedir(), "Orca"),
  resolve(homedir(), ".orca"),
];

/** @param {string} path @param {string} prefix */
export const pathHitsForbiddenFixturePrefix = (path, prefix) => {
  if (isCaseFoldedInside(path, prefix)) return true;
  const realPath = realExistingPath(path);
  const realPrefix = exactExistingRealPath(prefix);
  return (
    realPath !== undefined &&
    realPrefix !== undefined &&
    isCaseFoldedInside(realPath, realPrefix)
  );
};

/** @param {string} path @param {string} root */
export const pathHitsProtectedTrees = (path, root) =>
  forbiddenFixturePrefixes(root).some((prefix) =>
    pathHitsForbiddenFixturePrefix(path, prefix),
  );

/** @param {string} gitPath @param {string} root */
export const assertSafeFixtureGitPath = (gitPath, root) => {
  requireAbsolutePath(gitPath);
  const metadata = lstatSync(gitPath, { throwIfNoEntry: false });
  if (
    metadata === undefined ||
    metadata.isSymbolicLink() ||
    !metadata.isDirectory()
  ) {
    throw new Error("fixture_invalid");
  }
  const resolvedGitPath = resolve(gitPath);
  if (pathHitsProtectedTrees(resolvedGitPath, root)) {
    throw new Error("fixture_invalid");
  }
};

/**
 * Fence an operator-owned helper path that may not exist yet.
 * @param {string} path
 * @param {string} root
 * @param {string} [reason]
 */
export const assertSafeHelperOwnedPath = (
  path,
  root,
  reason = "prefix_invalid",
) => {
  if (!isAbsolute(path)) {
    throw new Error(reason);
  }
  const metadata = lstatSync(path, { throwIfNoEntry: false });
  if (metadata?.isSymbolicLink() === true) {
    throw new Error(reason);
  }
  if (pathHitsProtectedTrees(resolve(path), root)) {
    throw new Error(reason);
  }
};
