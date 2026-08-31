import { existsSync, lstatSync, mkdirSync } from "node:fs";
import {
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";

/** @param {string} directory @param {string} label */
const requireRealDirectoryChain = (directory, label) => {
  const absolute = resolve(directory);
  const root = parse(absolute).root;
  let cursor = root;
  const components = absolute.slice(root.length).split(sep).filter(Boolean);
  components.forEach((component) => {
    cursor = join(cursor, component);
    const metadata = lstatSync(cursor);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw new Error(`${label} has a symlinked or non-directory ancestor.`);
    }
  });
};

/**
 * @param {string} path
 * @param {string} trustedRoot
 * @param {string} label
 */
export const requireTrustedEvidencePath = (path, trustedRoot, label) => {
  const absolutePath = resolve(path);
  const absoluteRoot = resolve(trustedRoot);
  const pathFromRoot = relative(absoluteRoot, absolutePath);
  if (
    pathFromRoot === "" ||
    pathFromRoot === ".." ||
    pathFromRoot.startsWith(`..${sep}`) ||
    isAbsolute(pathFromRoot)
  ) {
    throw new Error(`${label} is outside its trusted authority root.`);
  }
  requireRealDirectoryChain(dirname(absolutePath), label);
};

/**
 * @param {string} path
 * @param {string} trustedRoot
 * @param {string} label
 */
export const ensureTrustedEvidenceDirectory = (path, trustedRoot, label) => {
  if (!existsSync(path)) {
    requireTrustedEvidencePath(path, trustedRoot, label);
    mkdirSync(path, { mode: 0o700, recursive: false });
  }
  requireTrustedEvidencePath(
    resolve(path, ".authority-check"),
    trustedRoot,
    label,
  );
  const metadata = lstatSync(path);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new Error(`${label} is not a real directory.`);
  }
};
