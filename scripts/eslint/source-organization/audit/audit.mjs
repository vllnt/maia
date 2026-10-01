import console from "node:console";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import process from "node:process";

import { isDirectRun } from "../../../dev/environment.mjs";
import { runChecked } from "../../../lib/process.mjs";
import {
  baselinePath,
  baselineSection,
  compareWithBaseline,
  readBaseline,
  serializeBaseline,
  shrinkBaseline,
  summarizeBaseline,
} from "../baseline/index.mjs";
import {
  repositoryRoot,
  ruleId,
  ruleIds,
  sourceRules,
} from "../plugin/index.mjs";
import {
  cachedFileSystem,
  describeSourceFile,
  diskFileSystem,
  fileKey,
} from "../source-file/index.mjs";

/**
 * @typedef {import("../baseline/baseline.mjs").Occurrences} Occurrences
 * @typedef {import("../source-file/source-file.mjs").FileSystem} FileSystem
 */

/** A path keyed as ESLint keys it, so nested trees such as third-party/x/packages/y/src do not count. @param {string} path */
const isWorkspaceSource = (path) => {
  const source = describeSourceFile(path);
  return source !== undefined && fileKey(source) === path;
};

/** Tracked and untracked, non-ignored source files that ESLint lints. @param {string} root */
export const listSourcePaths = (root) =>
  runChecked({
    arguments: ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    command: "git",
    cwd: root,
  })
    .split("\0")
    .filter(
      (path) =>
        path.length > 0 &&
        isWorkspaceSource(path) &&
        existsSync(resolve(root, path)),
    );

/** @param {Map<string, Map<string, number>>} occurrences @param {string} id @param {Readonly<{ count: number; key: string }>} violation */
const record = (occurrences, id, { count, key }) => {
  /** @type {Map<string, number>} */
  const entries = occurrences.get(id) ?? new Map();
  entries.set(key, Math.max(entries.get(key) ?? 0, count));
  occurrences.set(id, entries);
};

/**
 * Runs every rule over the given repository paths, as ESLint would, without
 * the baseline. Unreadable directories become findings, never counts.
 * @param {Readonly<{ fileSystem?: FileSystem; paths: ReadonlyArray<string>; root: string }>} input
 * @returns {Readonly<{ occurrences: Occurrences; unreadable: ReadonlyArray<string> }>}
 */
export const scanSourceOrganization = ({
  fileSystem = cachedFileSystem(diskFileSystem),
  paths,
  root,
}) => {
  /** @type {Map<string, Map<string, number>>} */
  const occurrences = new Map();
  /** @type {Set<string>} */
  const unreadable = new Set();
  paths.forEach((path) => {
    const filename = posix.join(root.replaceAll("\\", "/"), path);
    const source = describeSourceFile(filename);
    if (!source) return;
    const text = readFileSync(filename, "utf8");
    sourceRules.forEach((rule) => {
      rule.check({ fileSystem, source, text }).forEach((violation) => {
        if (violation.suppressible)
          record(occurrences, ruleId(rule), violation);
        else
          unreadable.add(
            `${violation.key}: ${ruleId(rule)} cannot read the directory`,
          );
      });
    });
  });
  return { occurrences, unreadable: [...unreadable].toSorted() };
};

/**
 * The repository gate behind lint-policy and the tooling test: any difference
 * between the tree and the shrinking baseline fails.
 * @param {Readonly<{ paths?: ReadonlyArray<string>; root?: string }>} [options]
 */
export const checkSourceOrganizationBaseline = ({
  root = repositoryRoot,
  paths = listSourcePaths(root),
} = {}) => {
  const baseline = readBaseline(resolve(root, baselinePath), ruleIds);
  const { occurrences, unreadable } = scanSourceOrganization({ paths, root });
  return {
    findings: [...unreadable, ...compareWithBaseline(occurrences, baseline)],
    occurrences,
    summary: summarizeBaseline(baseline),
  };
};

/**
 * Lowers or removes baseline entries that the tree no longer needs; it never
 * adds or raises one, so new violations still fail.
 * @param {Readonly<{ fileSystem?: FileSystem; paths?: ReadonlyArray<string>; root: string }>} options
 */
export const pruneSourceOrganizationBaseline = ({
  fileSystem,
  root,
  paths = listSourcePaths(root),
}) => {
  const file = resolve(root, baselinePath);
  const baseline = readBaseline(file, ruleIds);
  const { occurrences, unreadable } = scanSourceOrganization({
    ...(fileSystem === undefined ? {} : { fileSystem }),
    paths,
    root,
  });
  // An unreadable directory hides violations; pruning then would drop entries.
  if (unreadable.length > 0)
    throw new Error(`Refusing to prune:\n${unreadable.join("\n")}`);
  const document = /** @type {Record<string, unknown>} */ (
    JSON.parse(readFileSync(file, "utf8"))
  );
  const shrunk = shrinkBaseline(occurrences, baseline);
  document[baselineSection] = serializeBaseline(shrunk);
  writeFileSync(file, `${JSON.stringify(document, undefined, 2)}\n`);
  return summarizeBaseline(shrunk);
};

if (isDirectRun(import.meta.url)) {
  if (process.argv.slice(2).join(" ") === "--prune") {
    pruneSourceOrganizationBaseline({ root: repositoryRoot }).forEach(
      (line) => {
        console.info(line);
      },
    );
  } else {
    console.error("Usage: audit.mjs --prune");
    process.exitCode = 1;
  }
}
