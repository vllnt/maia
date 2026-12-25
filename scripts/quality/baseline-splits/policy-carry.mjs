import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dirname } from "node:path/posix";

import ts from "typescript";

import { runGit } from "../change-scope.mjs";

import { carriedAcrossSplits, splitsSince } from "./baseline-splits.mjs";

/** The allow-list of boundary adapters that the Effect lint rules read. */
export const policyPath = "scripts/eslint/effect-boundaries/policy/policy.mjs";

const SEPARATOR = " › ";

/**
 * One adapter of the policy, as `policy.mjs` lists it.
 * @typedef {Readonly<{ adapter: string; allows: ReadonlyArray<string>; files: ReadonlyArray<string>; reason: string }>} BoundaryAdapter
 */

const fix =
  "a split may move a path to a file it adds in or below the folder of a " +
  "file it makes smaller, with the adapter's name, capabilities and reason " +
  "unchanged; a renamed or deleted file carries nothing, and the code " +
  "around the list never changes " +
  "(docs/contributing/development.mdx#baselines-never-grow)";

/**
 * The identity of an adapter's body: its name, capabilities and reason. It
 * ends in a NUL, which no path holds, so no split reads it as a path.
 * @param {BoundaryAdapter} adapter
 */
const bodyOf = ({ adapter, allows, reason }) =>
  `${createHash("sha256")
    .update(JSON.stringify([adapter, [...new Set(allows)].toSorted(), reason]))
    .digest("hex")}\0`;

/**
 * The allow-list as entries, one per adapter and file: the adapter's body,
 * then the file. `baseline-splits.mjs` reads the file as a baseline entry's
 * path and the body as its rule.
 * @param {ReadonlyArray<BoundaryAdapter>} adapters
 * @returns {ReadonlyMap<string, number>}
 */
export const adapterEntries = (adapters) =>
  adapters
    .flatMap((adapter) =>
      adapter.files.map((file) => `${bodyOf(adapter)}${SEPARATOR}${file}`),
    )
    .reduce(
      (entries, entry) => entries.set(entry, (entries.get(entry) ?? 0) + 1),
      /** @type {Map<string, number>} */ (new Map()),
    );

/** @param {string} folder */
const depthOf = (folder) => (folder === "." ? 0 : folder.split("/").length);

/**
 * What the base's entries hold once the splits hand paths on: a released
 * file frees its entries for a file added in its folder or below. The
 * deepest folder hands on first, which leaves the most room above it.
 * @param {ReadonlyMap<string, number>} before
 * @param {ReadonlyMap<string, number>} after
 * @param {import("./baseline-splits.mjs").Splits} splits
 * @returns {ReadonlyMap<string, number>}
 */
const carriedByFolder = (before, after, splits) =>
  [...new Set([...splits.released].map((path) => dirname(path)))]
    .toSorted((one, other) => depthOf(other) - depthOf(one))
    .reduce(
      (allowed, folder) =>
        carriedAcrossSplits(allowed, after, {
          ...splits,
          added: new Set(
            [...splits.added].filter(
              (path) => folder === "." || path.startsWith(`${folder}/`),
            ),
          ),
          released: new Set(
            [...splits.released].filter((path) => dirname(path) === folder),
          ),
        }),
      before,
    );

/**
 * The tree's entries that the base's, plus the paths a split hands on, lack.
 * @param {ReadonlyArray<BoundaryAdapter>} before
 * @param {ReadonlyArray<BoundaryAdapter>} after
 * @param {import("./baseline-splits.mjs").Splits} splits
 * @returns {ReadonlyArray<string>}
 */
export const policyFindings = (before, after, splits) => {
  const entries = adapterEntries(after);
  const allowed = carriedByFolder(adapterEntries(before), entries, splits);
  const names = new Map(
    after.map((adapter) => [bodyOf(adapter), adapter.adapter]),
  );
  return [...entries]
    .filter(([entry, count]) => count > (allowed.get(entry) ?? 0))
    .map(([entry, count]) => {
      const cut = entry.indexOf(SEPARATOR);
      const known = allowed.get(entry) ?? 0;
      const what =
        known === 0
          ? "an entry the base lacks"
          : `${String(count)} times, up from ${String(known)}`;
      return `${policyPath}: adapter "${names.get(entry.slice(0, cut)) ?? ""}" lists ${entry.slice(cut + SEPARATOR.length)}, ${what}; ${fix}`;
    });
};

/** @param {unknown} value @returns {value is ReadonlyArray<string>} */
const isTexts = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** @param {Partial<Record<string, unknown>> | undefined} value @returns {value is BoundaryAdapter} */
const isAdapter = (value) =>
  typeof value?.adapter === "string" &&
  typeof value.reason === "string" &&
  [value.allows, value.files].every(isTexts);

/**
 * The array literal a declaration starts from, through `.map(...)` calls.
 * @param {ts.Node | undefined} node
 * @returns {ts.ArrayLiteralExpression | undefined}
 */
const listOf = (node) => {
  if (node === undefined || ts.isArrayLiteralExpression(node)) return node;
  return ts.isCallExpression(node) || ts.isPropertyAccessExpression(node)
    ? listOf(node.expression)
    : undefined;
};

const printer = ts.createPrinter({ removeComments: true });

/** @param {string} text */
const parsed = (text) =>
  ts.createSourceFile(policyPath, text, ts.ScriptTarget.Latest);

/** @returns {never} */
const refuse = () => {
  throw new TypeError("not plain data");
};

/** @param {ts.SourceFile} tree @param {string} name */
const initializerOf = (tree, name) =>
  tree.statements
    .filter(ts.isVariableStatement)
    .flatMap(({ declarationList }) => declarationList.declarations)
    .find(
      (declaration) =>
        ts.isIdentifier(declaration.name) && declaration.name.text === name,
    )?.initializer;

/** @param {ts.ObjectLiteralExpression} node @param {(node: ts.Node) => unknown} read */
const objectOf = (node, read) =>
  Object.fromEntries(
    node.properties.map((property) =>
      ts.isPropertyAssignment(property) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
        ? /** @type {[string, unknown]} */ ([
            property.name.text,
            read(property.initializer),
          ])
        : refuse(),
    ),
  );

/**
 * Plain data: strings, the constants it names, `Object.freeze` of data, and
 * arrays and objects of them. Anything else throws.
 * @param {ts.SourceFile} tree @param {ts.Node} node
 * @returns {unknown}
 */
const valueOf = (tree, node) => {
  /** @param {ts.Node} child */
  const read = (child) => valueOf(tree, child);
  const named = ts.isIdentifier(node)
    ? initializerOf(tree, node.text)
    : undefined;
  if (named) return read(named);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(read);
  if (ts.isObjectLiteralExpression(node)) return objectOf(node, read);
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(tree) === "Object.freeze"
  )
    return node.arguments.map((argument) => read(argument))[0];
  return refuse();
};

/**
 * What `valueOf` reads, or a text, which no list of adapters is.
 * @param {ts.SourceFile} tree @param {ts.Node} node
 */
const plainValue = (tree, node) => {
  try {
    return valueOf(tree, node);
  } catch {
    return "not plain data";
  }
};

/**
 * The adapters of a policy module's text, and the code around the list, with
 * `[]` for the list and no comments or layout. No code of the module runs.
 * Nothing when the list holds more than plain data.
 * @param {string} text
 * @returns {Readonly<{ adapters: ReadonlyArray<BoundaryAdapter>; code: string }> | undefined}
 */
export const readPolicy = (text) => {
  const tree = parsed(text);
  const list = listOf(initializerOf(tree, "boundaryAdapters"));
  const adapters = list && plainValue(tree, list);
  return list && Array.isArray(adapters) && adapters.every(isAdapter)
    ? {
        adapters,
        code: printer.printFile(
          parsed(
            `${text.slice(0, list.getStart(tree))}[]${text.slice(list.end)}`,
          ),
        ),
      }
    : undefined;
};

/** @param {string} what */
const cannot = (what) => `${policyPath}: ${what}; ${fix}`;

/**
 * The findings of a policy that differs from the base's: those of its code
 * around the list, then those of the list.
 * @param {string} before @param {string} after
 * @param {import("./baseline-splits.mjs").Splits} splits
 * @returns {ReadonlyArray<string>}
 */
const comparedFindings = (before, after, splits) => {
  const [old, now] = [readPolicy(before), readPolicy(after)];
  if (old === undefined || now === undefined)
    return [
      cannot(
        "the list of adapters is missing or not plain data, so the policy cannot be compared with the base's",
      ),
    ];
  return [
    ...(old.code === now.code
      ? []
      : [cannot("the change edits the code around the list of adapters")]),
    ...policyFindings(old.adapters, now.adapters, splits),
  ];
};

/** @param {ReturnType<import("./baseline-splits.mjs").Git>} run */
const failed = (run) => run.signal !== null || run.status !== 0;

/**
 * Every finding for the policy in the tree at `root` against its version at
 * the merge base of `base`. A policy the base lacks, or the change leaves
 * alone, gives none; every failure to read or compare gives a finding.
 * @param {string} root @param {string} base
 * @param {import("./baseline-splits.mjs").Git} [git]
 * @returns {ReadonlyArray<string>}
 */
export const checkPolicyCarry = (root, base, git = runGit) => {
  const mergeBase = git(root, ["merge-base", base, "HEAD"]);
  if (failed(mergeBase))
    return [cannot(`git found no merge base between ${base} and HEAD`)];
  const since = mergeBase.stdout.trim();
  const listed = git(root, ["ls-tree", "-z", since, "--", policyPath]);
  if (failed(listed))
    return [cannot(`git could not list the policy at ${since}`)];
  if (listed.stdout === "") return [];
  const shown = git(root, ["show", `${since}:${policyPath}`]);
  if (failed(shown))
    return [cannot(`git could not read the policy at ${since}`)];
  /** @type {string} */
  let after;
  try {
    after = readFileSync(join(root, policyPath), "utf8");
  } catch (error) {
    return [
      cannot(
        `the tree's policy cannot be read (${error instanceof Error ? error.message : String(error)}), so it cannot be compared with the base's`,
      ),
    ];
  }
  if (shown.stdout === after) return [];
  return comparedFindings(shown.stdout, after, splitsSince(root, since, git));
};
