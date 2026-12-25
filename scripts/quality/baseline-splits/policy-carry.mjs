import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dirname } from "node:path/posix";

import ts from "typescript";

import { runGit } from "../change-scope.mjs";

import { carriedAcrossSplits, splitsSince } from "./baseline-splits.mjs";

/**
 * The allow-list of boundary adapters that the Effect lint rules read. A
 * split may move one of its file paths to a file the change adds, and that
 * is all it may change in the policy module.
 */
export const policyPath = "scripts/eslint/effect-boundaries/policy/policy.mjs";

const SEPARATOR = " › ";

/**
 * One adapter of the policy, as `policy.mjs` lists it.
 * @typedef {Readonly<{ adapter: string; allows: ReadonlyArray<string>; files: ReadonlyArray<string>; reason: string }>} BoundaryAdapter
 */

const fix =
  "a split may move a path to a file it adds, in the folder of a file it " +
  "makes smaller or below it, with the adapter's name, capabilities and " +
  "reason unchanged; a renamed or deleted file carries nothing, the code " +
  "around the list never changes this way, and a new rule or a wider list " +
  "never lands this way (docs/contributing/development.mdx#baselines-never-grow)";

/**
 * The identity of an adapter's body: its name, its capabilities and its
 * reason. It ends in a NUL, which no path holds, so no split reads it as a
 * path whatever words the reason names.
 * @param {BoundaryAdapter} adapter
 */
const bodyOf = ({ adapter, allows, reason }) =>
  `${createHash("sha256")
    .update(JSON.stringify([adapter, [...new Set(allows)].toSorted(), reason]))
    .digest("hex")}\0`;

/**
 * The allow-list as entries, one per adapter and file: the body of the
 * adapter, then the file, so an entry changes whenever its adapter's body
 * does. `baseline-splits.mjs` reads the file of an entry as a baseline
 * entry's path and the body as its rule.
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
 * What the base's entries hold once the splits hand paths on. A released
 * file frees its entries for a file the change adds in its folder or below
 * it, so a file's exception never moves to an unrelated folder. The deepest
 * folder hands on first, which leaves the most room for the folders above.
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
 * What a policy's entries may hold after a change: the base's own, and a
 * file the change adds in place of a smaller file's, under the same adapter
 * body. Any other entry the tree lists is a finding.
 * @param {ReadonlyArray<BoundaryAdapter>} before the base's adapters
 * @param {ReadonlyArray<BoundaryAdapter>} after the tree's adapters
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
          ? `an entry the base lacks`
          : `${String(count)} times, up from ${String(known)}`;
      return `${policyPath}: adapter "${names.get(entry.slice(0, cut)) ?? ""}" lists ${entry.slice(cut + SEPARATOR.length)}, ${what}; ${fix}`;
    });
};

/** @param {unknown} value @returns {value is ReadonlyArray<string>} */
const isTexts = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** @param {unknown} value @returns {value is BoundaryAdapter} */
const isAdapter = (value) =>
  typeof value === "object" &&
  value !== null &&
  "adapter" in value &&
  typeof value.adapter === "string" &&
  "reason" in value &&
  typeof value.reason === "string" &&
  "allows" in value &&
  isTexts(value.allows) &&
  "files" in value &&
  isTexts(value.files);

/**
 * The adapters of a policy module's text. The module is self-contained data,
 * so it loads from a `data:` URL, which is how the base's copy loads
 * without a file on disk.
 * @param {string} text
 * @returns {Promise<ReadonlyArray<BoundaryAdapter>>}
 */
export const adaptersOf = async (text) => {
  /** @type {{ effectBoundariesPolicy?: { boundaryAdapters?: unknown } }} */
  const loaded = await import(
    `data:text/javascript;base64,${Buffer.from(text).toString("base64")}`
  );
  const adapters = loaded.effectBoundariesPolicy?.boundaryAdapters;
  if (!Array.isArray(adapters) || !adapters.every(isAdapter))
    throw new TypeError("it exports no list of boundary adapters");
  return adapters;
};

/**
 * Whether a node is plain data: strings, names, and arrays and objects of
 * them. Anything else could run code while the list builds.
 * @param {ts.Node} node
 * @returns {boolean}
 */
const isPlainData = (node) => {
  if (ts.isStringLiteralLike(node) || ts.isIdentifier(node)) return true;
  if (ts.isSpreadElement(node)) return isPlainData(node.expression);
  if (ts.isArrayLiteralExpression(node))
    return node.elements.every(isPlainData);
  return (
    ts.isObjectLiteralExpression(node) &&
    node.properties.every(
      (property) =>
        ts.isPropertyAssignment(property) &&
        (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
        isPlainData(property.initializer),
    )
  );
};

/**
 * The array literal a declaration starts from, through `.map(...)` and other
 * calls on it.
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
  ts.createSourceFile(
    policyPath,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );

/**
 * The policy module without its data: the list that `boundaryAdapters`
 * starts from becomes `[]`, and comments and layout drop away. What stays is
 * the code that reads the list, which a split never changes. Nothing when
 * the module has no such list, or the list holds more than plain data.
 * @param {string} text
 * @returns {string | undefined}
 */
export const codeAround = (text) => {
  const tree = parsed(text);
  const list = listOf(
    tree.statements
      .filter(ts.isVariableStatement)
      .flatMap(({ declarationList }) => declarationList.declarations)
      .find(
        ({ name }) => ts.isIdentifier(name) && name.text === "boundaryAdapters",
      )?.initializer,
  );
  return list?.elements.every(isPlainData)
    ? printer.printFile(
        parsed(
          `${text.slice(0, list.getStart(tree))}[]${text.slice(list.end)}`,
        ),
      )
    : undefined;
};

/** @param {string} what */
const cannot = (what) => `${policyPath}: ${what}; ${fix}`;

/**
 * The findings of the code around the list: none when both versions have
 * it, equal.
 * @param {string} before @param {string} after
 * @returns {ReadonlyArray<string>}
 */
const aroundFindings = (before, after) => {
  const old = codeAround(before);
  const now = codeAround(after);
  if (old === undefined || now === undefined)
    return [
      cannot(
        `the list of adapters is not plain data in the ${old === undefined ? "base" : "tree"}, so the code around it cannot be compared with the base's`,
      ),
    ];
  return old === now
    ? []
    : [cannot("the change edits the code around the list of adapters")];
};

/** @param {string} side @param {unknown} error */
const unreadable = (side, error) =>
  cannot(
    `the ${side}'s policy cannot be read (${error instanceof Error ? error.message : String(error)}), so it cannot be compared with the base's`,
  );

/**
 * The findings of a policy that loads and differs from the base's.
 * @param {string} before @param {string} after
 * @param {import("./baseline-splits.mjs").Splits} splits
 * @returns {Promise<ReadonlyArray<string>>}
 */
const comparedFindings = async (before, after, splits) => {
  const [old, now] = await Promise.allSettled([
    adaptersOf(before),
    adaptersOf(after),
  ]);
  if (old.status === "rejected") return [unreadable("base", old.reason)];
  if (now.status === "rejected") return [unreadable("tree", now.reason)];
  return [
    ...aroundFindings(before, after),
    ...policyFindings(old.value, now.value, splits),
  ];
};

/**
 * A git call that failed: it stopped on a signal or exited non-zero.
 * @param {ReturnType<import("./baseline-splits.mjs").Git>} run
 */
const failed = (run) => run.signal !== null || run.status !== 0;

/**
 * Every finding for the policy in the working tree at `root` against its
 * version at the merge base of `base`. A policy that the base lacks, or that
 * the change leaves unchanged, gives none; every other failure to read or
 * to compare gives a finding. The function reads the repository before its
 * first `await`, so a caller may drop the repository once it holds the
 * promise.
 * @param {string} root @param {string} base
 * @param {import("./baseline-splits.mjs").Git} [git]
 * @returns {Promise<ReadonlyArray<string>>}
 */
export const checkPolicyCarry = async (root, base, git = runGit) => {
  const mergeBase = git(root, ["merge-base", base, "HEAD"]);
  if (failed(mergeBase))
    return [cannot(`git found no merge base between ${base} and HEAD`)];
  const since = mergeBase.stdout.trim();
  const listed = git(root, [
    "ls-tree",
    "--name-only",
    "-z",
    since,
    "--",
    policyPath,
  ]);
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
    return [unreadable("tree", error)];
  }
  if (shown.stdout === after) return [];
  return comparedFindings(shown.stdout, after, splitsSince(root, since, git));
};
