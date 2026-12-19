import ts from "typescript";

/**
 * Every place a source file names another file by a relative path, read
 * from its syntax tree, so a string that looks like an import (a
 * fixture's text, a template literal, a comment) is never one:
 *
 * - a module specifier: `import`, `export ... from`, `import type`,
 *   `import x = require()`, `import()`, `require()`, `vi.mock()` and its
 *   kin, and `import("...")` types, JSDoc ones included;
 * - a URL relative to the module: `new URL("./x", import.meta.url)` and
 *   `import.meta.resolve("./x")`;
 * - a hop from the module's folder: the string segments after
 *   `import.meta.dirname` or `dirname(fileURLToPath(import.meta.url))` in a
 *   `join` or `resolve` call.
 *
 * Any other use of `import.meta.url`, `import.meta.dirname` or
 * `import.meta.filename` goes in a list, so a move that changes the file's
 * depth can flag it for review.
 */

/**
 * @typedef {Readonly<{ end: number; kind: "module" | "url"; start: number; text: string }>} Literal
 *   the text between the quotes, at [start, end)
 * @typedef {Readonly<{ end: number; quote: string; segments: ReadonlyArray<string>; start: number }>} Hop
 *   the string arguments after the folder, from the first one's start to the last one's end
 * @typedef {Readonly<{ hops: ReadonlyArray<Hop>; literals: ReadonlyArray<Literal>; locations: ReadonlyArray<number> }>} Found
 */

const VITEST_MODULE_CALLS = new Set([
  "doMock",
  "doUnmock",
  "importActual",
  "importMock",
  "mock",
  "unmock",
]);

/** @param {string} file */
const scriptKind = (file) => {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;
  return /\.[cm]?js$/u.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
};

/** @param {ts.Node | undefined} node @returns {node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral} */
const isText = (node) =>
  node !== undefined &&
  (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node));

/** `import.meta.<name>`. @param {ts.Node} node @param {string} name */
const isMeta = (node, name) =>
  ts.isPropertyAccessExpression(node) &&
  ts.isMetaProperty(node.expression) &&
  node.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
  node.name.text === name;

/** The callee's last name: `join` for `join` and `path.join`. @param {ts.Expression} callee */
const calleeName = (callee) => {
  if (ts.isIdentifier(callee)) return callee.text;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
};

/** `import.meta.dirname` or `dirname(fileURLToPath(import.meta.url))`. @param {ts.Node} node */
const isModuleFolder = (node) => {
  if (isMeta(node, "dirname")) return true;
  if (!ts.isCallExpression(node) || calleeName(node.expression) !== "dirname")
    return false;
  const [inner] = node.arguments;
  return (
    inner !== undefined &&
    ts.isCallExpression(inner) &&
    calleeName(inner.expression) === "fileURLToPath" &&
    inner.arguments[0] !== undefined &&
    isMeta(inner.arguments[0], "url")
  );
};

/**
 * The literal a call names a module with, for a module call.
 * @param {ts.CallExpression} node @returns {ts.Node | undefined}
 */
const moduleArgument = (node) => {
  const { expression } = node;
  const [first] = node.arguments;
  if (expression.kind === ts.SyntaxKind.ImportKeyword) return first;
  if (ts.isIdentifier(expression) && expression.text === "require")
    return first;
  if (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === "vi" &&
    VITEST_MODULE_CALLS.has(expression.name.text)
  )
    return first;
  return;
};

/**
 * The module literal a declaration or type names, if any.
 * @param {ts.Node} node @returns {ts.Node | undefined}
 */
const declaredModule = (node) => {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
    return node.argument.literal;
  return;
};

/**
 * @param {ts.SourceFile} source
 * @param {{ hops: Array<Hop>; literals: Array<Literal>; consumed: Set<number> }} found
 * @param {ts.Node} node
 */
const visit = (source, found, node) => {
  /** @param {ts.Node | undefined} literal @param {"module" | "url"} kind */
  const add = (literal, kind) => {
    if (!isText(literal) || !/^\.\.?(?:\/|$)/u.test(literal.text)) return;
    found.literals.push({
      end: literal.getEnd() - 1,
      kind,
      start: literal.getStart(source) + 1,
      text: literal.text,
    });
  };
  add(declaredModule(node), "module");
  if (ts.isCallExpression(node)) {
    add(moduleArgument(node), "module");
    if (isMeta(node.expression, "resolve")) add(node.arguments[0], "url");
    hop(source, found, node);
  }
  if (
    ts.isNewExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "URL"
  ) {
    const [path, url] = node.arguments ?? [];
    if (url === undefined || !isMeta(url, "url")) return;
    add(path, "url");
    if (isText(path)) found.consumed.add(url.getStart(source));
  }
};

/**
 * Where `import.meta` starts in a module folder expression.
 * @param {ts.Expression} base @param {ts.SourceFile} source
 */
const metaStart = (base, source) => {
  if (!ts.isCallExpression(base)) return base.getStart(source);
  const [inner] = base.arguments;
  const url =
    inner !== undefined && ts.isCallExpression(inner)
      ? inner.arguments[0]
      : undefined;
  return url?.getStart(source) ?? base.getStart(source);
};

/**
 * A `join` or `resolve` call from the module's folder through string
 * segments. The notices report a call with no string segment.
 * @param {ts.SourceFile} source
 * @param {{ hops: Array<Hop>; consumed: Set<number> }} found
 * @param {ts.CallExpression} node
 */
const hop = (source, found, node) => {
  const name = calleeName(node.expression);
  const [base, ...rest] = node.arguments;
  if ((name !== "join" && name !== "resolve") || !base || !isModuleFolder(base))
    return;
  const stop = rest.findIndex((argument) => !isText(argument));
  const segments = (stop === -1 ? rest : rest.slice(0, stop)).filter(isText);
  const first = segments[0];
  const last = segments.at(-1);
  if (!first || !last) return;
  found.consumed.add(metaStart(base, source));
  found.hops.push({
    end: last.getEnd(),
    quote: source.text[first.getStart(source)] ?? '"',
    segments: segments.map((segment) => segment.text),
    start: first.getStart(source),
  });
};

/**
 * Every relative path a file names, and each `import.meta` use no rewrite covers.
 * @param {string} file @param {string} text @returns {Found}
 */
export const findSpecifiers = (file, text) => {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(file),
  );
  /** @type {{ hops: Array<Hop>; literals: Array<Literal>; consumed: Set<number>; meta: Array<number> }} */
  const found = { consumed: new Set(), hops: [], literals: [], meta: [] };
  /** @param {ts.Node} node */
  const walk = (node) => {
    visit(source, found, node);
    if (
      isMeta(node, "url") ||
      isMeta(node, "dirname") ||
      isMeta(node, "filename")
    )
      found.meta.push(node.getStart(source));
    const { jsDoc } = /** @type {{ jsDoc?: ReadonlyArray<ts.Node> }} */ (node);
    jsDoc?.forEach(walk);
    ts.forEachChild(node, walk);
  };
  walk(source);
  return {
    hops: found.hops,
    literals: found.literals.toSorted(
      (left, right) => left.start - right.start,
    ),
    locations: found.meta.filter((start) => !found.consumed.has(start)),
  };
};
