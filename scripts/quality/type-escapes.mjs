import console from "node:console";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";

import ts from "typescript";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { runChecked } from "../lib/process.mjs";

/**
 * Type escapes (docs/contributing/development.mdx#type-escapes): each place
 * the code tells the compiler to stop checking. The TypeScript parser finds
 * them, so a comment or a string that names one never counts. The count of
 * each file sits in a baseline that never grows: a new escape fails, and so
 * does a baseline entry dropped while its escape stays.
 * @typedef {"@ts-expect-error" | "@ts-ignore" | "@ts-nocheck" | "as any" | "as unknown as" | "explicit any"} Kind
 * @typedef {Readonly<Partial<Record<Kind, number>>>} Counts
 * @typedef {Readonly<{ files: Readonly<Record<string, Counts>>; schemaVersion: 1 }>} Baseline
 */

export const baselinePath = "scripts/quality/type-escapes-baseline.json";

const typed = /\.(?:[cm]?ts|tsx)$/u;
/** The comment directives TypeScript itself reads, as its scanner matches them. */
const lineDirective = /^\/\/\/?\s*@(ts-expect-error|ts-ignore|ts-nocheck)\b/u;
const blockDirective = /^(?:\/|\*)*\s*@(ts-expect-error|ts-ignore)\b/u;

/** @param {ts.Node} node */
const isAssertion = (node) =>
  ts.isAsExpression(node) || ts.isTypeAssertionExpression(node);

/** @param {ts.Expression} node @returns {ts.Expression} */
const unwrapped = (node) =>
  ts.isParenthesizedExpression(node) ? unwrapped(node.expression) : node;

/**
 * The escapes in a syntax tree. `x as unknown as T` counts once, at the
 * outer assertion; `as any` counts the assertion, never its keyword.
 * @param {ts.SourceFile} source @returns {ReadonlyArray<Kind>}
 */
const syntaxEscapes = (source) => {
  /** @type {Array<Kind>} */
  const kinds = [];
  /** @param {ts.Node} node @param {ts.Node} parent */
  const visit = (node, parent) => {
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      const inner = unwrapped(node.expression);
      if (node.type.kind === ts.SyntaxKind.AnyKeyword) kinds.push("as any");
      if (
        isAssertion(inner) &&
        inner.type.kind === ts.SyntaxKind.UnknownKeyword
      )
        kinds.push("as unknown as");
    } else if (
      node.kind === ts.SyntaxKind.AnyKeyword &&
      !(
        (ts.isAsExpression(parent) || ts.isTypeAssertionExpression(parent)) &&
        parent.type === node
      )
    )
      kinds.push("explicit any");
    ts.forEachChild(node, (child) => {
      visit(child, node);
    });
  };
  visit(source, source);
  return kinds;
};

/**
 * The directive a comment holds, if any.
 * @param {string} text the comment, delimiters included
 * @returns {ReadonlyArray<Kind>}
 */
const commentEscapes = (text) => {
  const lastLine = text.slice(text.lastIndexOf("\n") + 1);
  const match = text.startsWith("//")
    ? lineDirective.exec(text)
    : blockDirective.exec(lastLine);
  const name = match?.[1];
  return name === undefined ? [] : [/** @type {Kind} */ (`@${name}`)];
};

/**
 * The comments of a file, each once. A comment is leading trivia of the
 * token after it, so reading the comments before each token reads every
 * comment.
 * @param {ts.SourceFile} source @returns {ReadonlyArray<string>}
 */
const commentsOf = (source) => {
  const { text } = source;
  /** @type {Map<number, string>} */
  const comments = new Map();
  /** @param {ts.Node} node */
  const visit = (node) => {
    const children = node.getChildren(source);
    if (children.length === 0)
      (ts.getLeadingCommentRanges(text, node.pos) ?? []).forEach(
        ({ end, pos }) => comments.set(pos, text.slice(pos, end)),
      );
    children.forEach(visit);
  };
  visit(source);
  return [...comments.values()];
};

/**
 * Words every escape spells out. A file without any of them holds no escape
 * and is not parsed; in one that has them, the parser decides which
 * mention is an escape.
 */
const escapeWords = /\bany\b|\bunknown\b|@ts-/u;

/**
 * Every escape in one file.
 * @param {string} path @param {string} text
 * @returns {Counts}
 */
export const escapesIn = (path, text) => {
  if (!escapeWords.test(text)) return {};
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    false,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const kinds = [
    ...syntaxEscapes(source),
    ...(text.includes("@ts-")
      ? commentsOf(source).flatMap(commentEscapes)
      : []),
  ];
  return kinds.reduce(
    (counts, kind) => ({ ...counts, [kind]: (counts[kind] ?? 0) + 1 }),
    /** @type {Partial<Record<Kind, number>>} */ ({}),
  );
};

/** The typed source files git knows, tracked or new. @param {string} root */
const typedFiles = (root) =>
  runChecked({
    arguments: ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    command: "git",
    cwd: root,
  })
    .split("\0")
    .filter((path) => typed.test(path) && existsSync(resolve(root, path)))
    .sort();

/**
 * Every file with an escape, and its counts.
 * @param {string} root @returns {Readonly<Record<string, Counts>>}
 */
export const countEscapes = (root) =>
  Object.fromEntries(
    typedFiles(root).flatMap((path) => {
      const counts = escapesIn(path, readFileSync(resolve(root, path), "utf8"));
      return Object.keys(counts).length > 0
        ? [/** @type {const} */ ([path, counts])]
        : [];
    }),
  );

/**
 * Pure: a file above its baseline count, or a baseline count above the
 * file's, as a message that names the file, the escape and the fix.
 * @param {Baseline} baseline @param {Readonly<Record<string, Counts>>} counts
 * @returns {ReadonlyArray<string>}
 */
export const escapeFindings = (baseline, counts) => {
  const paths = [
    ...new Set([...Object.keys(baseline.files), ...Object.keys(counts)]),
  ].sort();
  return paths.flatMap((path) => {
    const found = counts[path] ?? {};
    const allowed = baseline.files[path] ?? {};
    const kinds = /** @type {ReadonlyArray<Kind>} */ ([
      ...new Set([...Object.keys(allowed), ...Object.keys(found)]),
    ]).toSorted();
    return kinds.flatMap((kind) => {
      const count = found[kind] ?? 0;
      const limit = allowed[kind] ?? 0;
      if (count > limit)
        return [
          `${path}: ${String(count)} \`${kind}\` where the baseline allows ${String(limit)}; decode the value with an Effect Schema or a typed guard instead (docs/contributing/development.mdx#type-escapes)`,
        ];
      if (count < limit)
        return [
          `${baselinePath}: ${path} has ${String(count)} \`${kind}\`, the baseline ${String(limit)}; run "node scripts/quality/type-escapes.mjs --prune"`,
        ];
      return [];
    });
  });
};

/**
 * The baseline lowered to the code. A count above the baseline throws:
 * pruning never adds an escape.
 * @param {Baseline} baseline @param {Readonly<Record<string, Counts>>} counts
 * @returns {Baseline}
 */
export const prunedBaseline = (baseline, counts) => {
  const grown = escapeFindings(baseline, counts).filter(
    (finding) => !finding.startsWith(baselinePath),
  );
  if (grown.length > 0)
    throw new Error(`Refusing to prune; new escapes:\n${grown.join("\n")}`);
  return {
    files: Object.fromEntries(
      Object.entries(counts).toSorted(([left], [right]) =>
        left.localeCompare(right),
      ),
    ),
    schemaVersion: baseline.schemaVersion,
  };
};

/** @param {string} root @returns {Baseline} */
const readBaseline = (root) => {
  /** @type {Baseline} */
  const baseline = JSON.parse(
    readFileSync(resolve(root, baselinePath), "utf8"),
  );
  return baseline;
};

/** @param {Readonly<Record<string, Counts>>} counts */
const total = (counts) =>
  Object.values(counts)
    .flatMap((kinds) => Object.values(kinds))
    .reduce((sum, count) => sum + count, 0);

const run = () => {
  const [flag, ...rest] = process.argv.slice(2);
  if (rest.length > 0 || (flag !== undefined && flag !== "--prune"))
    throw new Error("Usage: type-escapes.mjs [--prune]");
  const counts = countEscapes(repositoryRoot);
  if (flag === "--prune") {
    writeFileSync(
      resolve(repositoryRoot, baselinePath),
      `${JSON.stringify(prunedBaseline(readBaseline(repositoryRoot), counts), undefined, 2)}\n`,
    );
    return;
  }
  const findings = escapeFindings(readBaseline(repositoryRoot), counts);
  console.info(
    `Type escapes: ${String(total(counts))} in ${String(Object.keys(counts).length)} files.`,
  );
  findings.forEach((line) => {
    console.error(line);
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
