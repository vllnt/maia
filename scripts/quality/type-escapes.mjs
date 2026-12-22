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
 * @typedef {Readonly<{ files: Readonly<Record<string, Counts>>; schemaVersion: 1; splitsCarryBaselineUntil?: string }>} Baseline
 */

export const baselinePath = "scripts/quality/type-escapes-baseline.json";

const typed = /\.(?:[cm]?ts|tsx)$/u;
/** @param {ts.Node} node */
const isAssertion = (node) =>
  ts.isAsExpression(node) || ts.isTypeAssertionExpression(node);

/**
 * The value under parentheses, `!` and `satisfies`, which change no type an
 * assertion sees.
 * @param {ts.Expression} node @returns {ts.Expression}
 */
const unwrapped = (node) =>
  ts.isParenthesizedExpression(node) ||
  ts.isNonNullExpression(node) ||
  ts.isSatisfiesExpression(node)
    ? unwrapped(node.expression)
    : node;

/** @param {ts.TypeNode} node @returns {ts.SyntaxKind} */
const typeKind = (node) =>
  ts.isParenthesizedTypeNode(node) ? typeKind(node.type) : node.kind;

/**
 * The escapes in a syntax tree. `x as unknown as T` counts once, at the
 * outer assertion; `as any` counts the assertion, never its keyword.
 * @param {ts.SourceFile} source @returns {ReadonlyArray<Kind>}
 */
const syntaxEscapes = (source) => {
  /** @type {Array<Kind>} */
  const kinds = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (isAssertion(node)) {
      const inner = unwrapped(node.expression);
      const asAny = typeKind(node.type) === ts.SyntaxKind.AnyKeyword;
      if (asAny) kinds.push("as any");
      if (
        isAssertion(inner) &&
        typeKind(inner.type) === ts.SyntaxKind.UnknownKeyword
      )
        kinds.push("as unknown as");
      visit(node.expression);
      if (!asAny) visit(node.type);
      return;
    }
    if (node.kind === ts.SyntaxKind.AnyKeyword) kinds.push("explicit any");
    ts.forEachChild(node, visit);
  };
  visit(source);
  return kinds;
};

/**
 * The parts of a parsed file TypeScript keeps internal: the `@ts-ignore`
 * and `@ts-expect-error` comments its checker obeys, and the file's
 * `@ts-nocheck` pragma. Reading them, not the comment text, counts what
 * the compiler applies, wherever the comment sits and whatever its form.
 * A directive's `type` is TypeScript's internal CommentDirectiveType: 0
 * for `@ts-expect-error`, 1 for `@ts-ignore`. The parser records a
 * directive again each time it rescans the code after it while looking
 * ahead, so a directive counts once per position.
 * @typedef {Readonly<{
 *   checkJsDirective?: Readonly<{ enabled: boolean }>;
 *   commentDirectives?: ReadonlyArray<
 *     Readonly<{ range: Readonly<{ pos: number }>; type: number }>
 *   >;
 * }>} ParsedDirectives
 */

/** @type {ReadonlyMap<number, Kind>} */
const directiveKinds = new Map([
  [0, "@ts-expect-error"],
  [1, "@ts-ignore"],
]);

/** @param {number} type @returns {Kind} */
const directiveKind = (type) => {
  const kind = directiveKinds.get(type);
  if (kind === undefined)
    throw new Error(
      `type-escapes: TypeScript ${ts.version} records a comment directive of unknown type ${String(type)}; update directiveKinds in scripts/quality/type-escapes.mjs before counting`,
    );
  return kind;
};

/** @param {ts.SourceFile} source @returns {ReadonlyArray<Kind>} */
const directiveEscapes = (source) => {
  const parsed = /** @type {ParsedDirectives} */ (
    /** @type {unknown} */ (source)
  );
  return [
    ...(parsed.checkJsDirective?.enabled === false
      ? [/** @type {const} */ ("@ts-nocheck")]
      : []),
    ...new Map(
      (parsed.commentDirectives ?? []).map(({ range, type }) => [
        range.pos,
        directiveKind(type),
      ]),
    ).values(),
  ];
};

/**
 * Fails when this TypeScript no longer records the directives where
 * `directiveEscapes` reads them, or numbers them differently, so an
 * upgrade cannot make the count drop to zero unnoticed.
 */
export const assertDirectivesReadable = () => {
  const probe = ts.createSourceFile(
    "probe.ts",
    "// @ts-nocheck\n// @ts-expect-error\n// @ts-ignore\nexport {};\n",
    ts.ScriptTarget.Latest,
  );
  const read = directiveEscapes(probe).join(" ");
  if (read !== "@ts-nocheck @ts-expect-error @ts-ignore")
    throw new Error(
      `type-escapes: TypeScript ${ts.version} no longer records comment directives where directiveEscapes in scripts/quality/type-escapes.mjs reads them (read "${read}"); update it before counting`,
    );
};

/**
 * Words every escape spells out. A file without any of them holds no escape
 * and is not parsed; in one that has them, the parser decides which
 * mention is an escape.
 */
const escapeWords = /\bany\b|\bunknown\b|@ts-/iu;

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
  const kinds = [...syntaxEscapes(source), ...directiveEscapes(source)];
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
export const countEscapes = (root) => {
  assertDirectivesReadable();
  return Object.fromEntries(
    typedFiles(root).flatMap((path) => {
      const counts = escapesIn(path, readFileSync(resolve(root, path), "utf8"));
      return Object.keys(counts).length > 0
        ? [/** @type {const} */ ([path, counts])]
        : [];
    }),
  );
};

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
    // The pure-split date of the baseline check stays until a change drops it.
    ...(baseline.splitsCarryBaselineUntil === undefined
      ? {}
      : { splitsCarryBaselineUntil: baseline.splitsCarryBaselineUntil }),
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
