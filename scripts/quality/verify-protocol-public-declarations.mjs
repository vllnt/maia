import console from "node:console";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import process from "node:process";

import ts from "typescript";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

const maximumDeclarationBytes = 256 * 1024;
const maximumGraphBytes = 2 * 1024 * 1024;
// Approved presentation catalog, contract and index add three files to the
// 66-file container/R1a graph; the coordinator tool registry and its index add
// two more (S4c); the port lease contract (S16) and the emergency hold
// contract (S20) add one each. Routing the package entry and contract imports
// through scope indexes (source organization SO6d) adds 28 re-exporting index
// declarations, including the local-node policy scope and the execution
// catalog, placement, relocation and worktree scopes, and no implementation
// declaration. The feature registry reaches the voice and container feature
// descriptors through those scopes' entries, so its graph (109 files) now
// sets the shared ceiling. Byte ceilings and runtime-leakage checks remain
// unchanged.
const maximumGraphFiles = 109;
const forbiddenRuntimePattern = /^(?:(?:effect|zod)(?:\/|$)|@effect\/)/u;

/** @param {string} path */
const declarationPath = (path) => {
  if (path.endsWith(".d.ts")) return path;
  if (path.endsWith(".js")) return `${path.slice(0, -3)}.d.ts`;
  return `${path}.d.ts`;
};

/** @param {string} root @param {string} current @param {string} specifier */
const inspectDeclarationImport = (root, current, specifier) => {
  if (forbiddenRuntimePattern.test(specifier)) {
    return {
      findings: [
        `${relative(root, current)}: public declarations expose ${specifier}`,
      ],
      pending: [],
    };
  }
  if (!specifier.startsWith(".")) return { findings: [], pending: [] };

  const candidate = resolve(dirname(current), declarationPath(specifier));
  const candidateRelative = relative(root, candidate);
  return candidateRelative.startsWith("..") || isAbsolute(candidateRelative)
    ? {
        findings: [
          `${relative(root, current)}: declaration import escapes its package root`,
        ],
        pending: [],
      }
    : { findings: [], pending: [candidate] };
};

/** @param {string} root @param {string} current @param {import("node:fs").Stats} metadata */
const inspectDeclarationMetadata = (root, current, metadata) => {
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    return {
      bytes: 0,
      findings: [
        `${relative(root, current)}: declaration must be a regular file`,
      ],
      pending: [],
    };
  }
  if (metadata.size > maximumDeclarationBytes) {
    return {
      bytes: 0,
      findings: [
        `${relative(root, current)}: declaration exceeds ${String(maximumDeclarationBytes)} bytes`,
      ],
      pending: [],
    };
  }
  return false;
};

/** @param {string} root @param {string} current @param {string} content */
const inspectDeclarationContent = (root, current, content) => {
  const preprocessed = ts.preProcessFile(content, true, true);
  const references = [
    ...preprocessed.importedFiles,
    ...preprocessed.referencedFiles,
    ...preprocessed.typeReferenceDirectives,
  ];
  const results = references.map(({ fileName }) =>
    inspectDeclarationImport(root, current, fileName),
  );
  return {
    findings: results.flatMap(({ findings }) => findings),
    pending: results.flatMap(({ pending }) => pending),
  };
};

/** @param {string} root @param {string} current */
const readDeclaration = (root, current) => {
  if (!existsSync(current)) {
    return {
      bytes: 0,
      findings: [`${relative(root, current)}: declaration is missing`],
      pending: [],
    };
  }
  const metadata = lstatSync(current);
  const metadataFailure = inspectDeclarationMetadata(root, current, metadata);
  if (metadataFailure !== false) return metadataFailure;
  const content = readFileSync(current, "utf8");
  const result = inspectDeclarationContent(root, current, content);
  return {
    bytes: metadata.size,
    findings: result.findings,
    pending: result.pending,
  };
};

/**
 * @typedef {Readonly<{
 *   pending: ReadonlyArray<string>;
 *   root: string;
 *   totalBytes: number;
 *   visited: ReadonlySet<string>;
 * }>} DeclarationGraphState
 */

/**
 * @param {DeclarationGraphState} state
 * @returns {ReadonlyArray<string>}
 */
const inspectPendingDeclarations = (state) => {
  const { pending, root, totalBytes, visited } = state;
  const [current, ...remaining] = pending;
  if (current === undefined) return [];
  if (visited.has(current))
    return inspectPendingDeclarations({ ...state, pending: remaining });
  const nextVisited = new Set([...visited, current]);
  if (nextVisited.size > maximumGraphFiles)
    return [
      `public declaration graph exceeds ${String(maximumGraphFiles)} files`,
    ];
  const result = readDeclaration(root, current);
  const nextTotalBytes = totalBytes + result.bytes;
  if (nextTotalBytes > maximumGraphBytes)
    return [
      ...result.findings,
      `public declaration graph exceeds ${String(maximumGraphBytes)} bytes`,
    ];
  return [
    ...result.findings,
    ...inspectPendingDeclarations({
      ...state,
      pending: [...remaining, ...result.pending],
      totalBytes: nextTotalBytes,
      visited: nextVisited,
    }),
  ];
};

/**
 * Verify the declaration graph reachable through the public protocol entry,
 * rather than rejecting private implementation declarations shipped beside it.
 *
 * A subpath entry below the distribution root passes that root explicitly so
 * its sibling scopes stay inside the package boundary.
 *
 * @param {string} entryPath
 * @param {string} [declarationRoot]
 * @returns {ReadonlyArray<string>}
 */
export const inspectProtocolPublicDeclarations = (
  entryPath,
  declarationRoot = dirname(resolve(entryPath)),
) => {
  const absoluteEntry = resolve(entryPath);
  const absoluteRoot = resolve(declarationRoot);
  const entryRelative = relative(absoluteRoot, absoluteEntry);
  if (entryRelative.startsWith("..") || isAbsolute(entryRelative))
    return [`${entryPath}: declaration entry is outside its package root`];
  return inspectPendingDeclarations({
    pending: [absoluteEntry],
    root: absoluteRoot,
    totalBytes: 0,
    visited: new Set(),
  });
};

const run = () => {
  const [entry, declarationRoot, ...unexpected] = process.argv.slice(2);
  if (entry === undefined || unexpected.length > 0) {
    throw new Error(
      "Usage: verify-protocol-public-declarations.mjs <dist/index.d.ts> [dist]",
    );
  }
  const absoluteEntry = resolve(repositoryRoot, entry);
  const findings = inspectProtocolPublicDeclarations(
    absoluteEntry,
    declarationRoot === undefined
      ? dirname(absoluteEntry)
      : resolve(repositoryRoot, declarationRoot),
  );
  findings.forEach((finding) => {
    console.error(finding);
  });
  if (findings.length > 0) process.exitCode = 1;
};

if (isDirectRun(import.meta.url)) {
  try {
    run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
