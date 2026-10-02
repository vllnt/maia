import console from "node:console";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import process from "node:process";

import { isDirectRun } from "../../../dev/environment.mjs";
import { runChecked } from "../../../lib/process.mjs";
import {
  baselinePath,
  compareWithBaseline,
  readBaseline,
  serializeBaseline,
  shrinkBaseline,
  summarizeBaseline,
} from "../baseline/index.mjs";
import {
  repositoryRoot,
  rulesetRuleId,
  rulesetRuleIds,
  sourceOrganizationRuleset,
} from "../plugin/index.mjs";
import {
  cachedFileSystem,
  describeSourceFile,
  diskFileSystem,
  fileKey,
} from "../source-file/index.mjs";

/**
 * @typedef {import("../baseline/baseline.mjs").Occurrences} Occurrences
 * @typedef {import("../plugin/plugin.mjs").Ruleset} Ruleset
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
 * @typedef {Readonly<{ fileSystem?: FileSystem; paths: ReadonlyArray<string>; root: string }>} ScanInput
 * @typedef {Readonly<{ occurrences: Occurrences; unreadable: ReadonlyArray<string> }>} Scan
 */

/**
 * Runs every rule of a ruleset over the given repository paths, as ESLint
 * would, without the baseline. Unreadable directories become findings, never
 * counts.
 * @param {Ruleset} ruleset @param {ScanInput} input @returns {Scan}
 */
export const scanRuleset = (
  ruleset,
  { fileSystem = cachedFileSystem(diskFileSystem), paths, root },
) => {
  /** @type {Map<string, Map<string, number>>} */
  const occurrences = new Map();
  /** @type {Set<string>} */
  const unreadable = new Set();
  paths.forEach((path) => {
    const filename = posix.join(root.replaceAll("\\", "/"), path);
    const source = describeSourceFile(filename);
    if (!source) return;
    const text = readFileSync(filename, "utf8");
    ruleset.rules.forEach((rule) => {
      const id = rulesetRuleId(ruleset, rule);
      rule.check({ fileSystem, source, text }).forEach((violation) => {
        if (violation.suppressible) record(occurrences, id, violation);
        else
          unreadable.add(`${violation.key}: ${id} cannot read the directory`);
      });
    });
  });
  return { occurrences, unreadable: [...unreadable].toSorted() };
};

/**
 * The repository gate behind lint-policy and the tooling tests: any
 * difference between the tree and the ruleset's shrinking ledger fails.
 * @param {Ruleset} ruleset
 * @param {Readonly<{ paths?: ReadonlyArray<string>; root?: string }>} [options]
 */
export const checkRulesetBaseline = (
  ruleset,
  { root = repositoryRoot, paths = listSourcePaths(root) } = {},
) => {
  const baseline = readBaseline(
    resolve(root, baselinePath),
    rulesetRuleIds(ruleset),
    ruleset.ledger,
  );
  const { occurrences, unreadable } = scanRuleset(ruleset, { paths, root });
  return {
    findings: [
      ...unreadable,
      ...compareWithBaseline(occurrences, baseline, ruleset.ledger),
    ],
    occurrences,
    summary: summarizeBaseline(baseline, ruleset.ledger),
  };
};

/**
 * Lowers or removes ledger entries that the tree no longer needs; it never
 * adds or raises one, so new violations still fail.
 * @param {Ruleset} ruleset
 * @param {Readonly<{ fileSystem?: FileSystem; paths?: ReadonlyArray<string>; root: string }>} options
 */
export const pruneRulesetBaseline = (
  ruleset,
  { fileSystem, root, paths = listSourcePaths(root) },
) => {
  const file = resolve(root, baselinePath);
  const baseline = readBaseline(file, rulesetRuleIds(ruleset), ruleset.ledger);
  const { occurrences, unreadable } = scanRuleset(ruleset, {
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
  document[ruleset.ledger.section] = serializeBaseline(shrunk);
  writeFileSync(file, `${JSON.stringify(document, undefined, 2)}\n`);
  return summarizeBaseline(shrunk, ruleset.ledger);
};

/** @param {Omit<ScanInput, "fileSystem"> & Readonly<{ fileSystem?: FileSystem }>} input */
export const scanSourceOrganization = (input) =>
  scanRuleset(sourceOrganizationRuleset, input);

/** @param {Readonly<{ paths?: ReadonlyArray<string>; root?: string }>} [options] */
export const checkSourceOrganizationBaseline = (options) =>
  checkRulesetBaseline(sourceOrganizationRuleset, options);

/** @param {Readonly<{ fileSystem?: FileSystem; paths?: ReadonlyArray<string>; root: string }>} options */
export const pruneSourceOrganizationBaseline = (options) =>
  pruneRulesetBaseline(sourceOrganizationRuleset, options);

/**
 * The `--prune` command line of a ruleset's audit module: lowers its ledger
 * to the tree and prints the summary.
 * @param {Ruleset} ruleset @param {string} usage
 */
export const runRulesetPrune = (ruleset, usage) => {
  if (process.argv.slice(2).join(" ") === "--prune") {
    pruneRulesetBaseline(ruleset, { root: repositoryRoot }).forEach((line) => {
      console.info(line);
    });
  } else {
    console.error(usage);
    process.exitCode = 1;
  }
};

if (isDirectRun(import.meta.url))
  runRulesetPrune(sourceOrganizationRuleset, "Usage: audit.mjs --prune");
