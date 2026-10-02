import { posix } from "node:path";

import ts from "typescript";

/**
 * @typedef {import("../../source-organization/source-file/source-file.mjs").SourceFile} SourceFile
 * @typedef {import("../../source-organization/source-file/violation.mjs").Report} Report
 * @typedef {Readonly<{ imported: string; module: string; typeOnly: boolean }>} ImportBinding
 */

/** @type {Readonly<Record<string, ts.ScriptKind>>} */
const scriptKinds = {
  [".cjs"]: ts.ScriptKind.JS,
  [".cts"]: ts.ScriptKind.TS,
  [".js"]: ts.ScriptKind.JS,
  [".jsx"]: ts.ScriptKind.JSX,
  [".mjs"]: ts.ScriptKind.JS,
  [".mts"]: ts.ScriptKind.TS,
  [".ts"]: ts.ScriptKind.TS,
  [".tsx"]: ts.ScriptKind.TSX,
};

/**
 * One parse serves every rule ESLint runs on the same file.
 * @type {{ filename: string; text: string; tree: ts.SourceFile } | undefined}
 */
let lastParse;

/**
 * The file's syntax tree, with parent links, parsed once per text.
 * @param {string} filename @param {string} text
 */
export const parseSyntax = (filename, text) => {
  if (lastParse?.filename === filename && lastParse.text === text)
    return lastParse.tree;
  const tree = ts.createSourceFile(
    filename,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKinds[posix.extname(filename)] ?? ts.ScriptKind.TS,
  );
  lastParse = { filename, text, tree };
  return tree;
};

/** @param {ts.SourceFile} tree @param {number} position */
const positionOf = (tree, position) => {
  const { character, line } = tree.getLineAndCharacterOfPosition(position);
  return { column: character, line: line + 1 };
};

/**
 * An ESLint report at a node's source range: a message id, or one with the
 * data its message interpolates.
 * @param {ts.SourceFile} tree @param {ts.Node} node
 * @param {string | Readonly<{ data: Readonly<Record<string, string>>; messageId: string }>} message
 * @returns {Report}
 */
export const reportAt = (tree, node, message) => ({
  data: typeof message === "string" ? {} : message.data,
  loc: {
    end: positionOf(tree, node.getEnd()),
    start: positionOf(tree, node.getStart(tree)),
  },
  messageId: typeof message === "string" ? message : message.messageId,
});

/** Every node of the tree, depth first. @param {ts.Node} root @returns {ReadonlyArray<ts.Node>} */
export const nodesOf = (root) => {
  /** @type {Array<ts.Node>} */
  const nodes = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    nodes.push(node);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(root, visit);
  return nodes;
};

/** @param {ts.Node} node @param {string} name */
export const isIdentifierNamed = (node, name) =>
  ts.isIdentifier(node) && node.text === name;

/**
 * `object.property`, optionally through `globalThis`, `window` or `self`.
 * @param {ts.Node} node @param {string} object @param {string} property
 */
export const isMemberOf = (node, object, property) =>
  ts.isPropertyAccessExpression(node) &&
  node.name.text === property &&
  (isIdentifierNamed(node.expression, object) ||
    isGlobalMember(node.expression, object));

const globalObjects = new Set(["globalThis", "self", "window"]);

/** `globalThis.name`, `window.name` or `self.name`. @param {ts.Node} node @param {string} name */
export const isGlobalMember = (node, name) =>
  ts.isPropertyAccessExpression(node) &&
  node.name.text === name &&
  ts.isIdentifier(node.expression) &&
  globalObjects.has(node.expression.text);

/** `import type …`, which loads nothing at runtime. @param {ts.ImportClause} clause */
export const isTypeOnlyClause = (clause) =>
  clause.phaseModifier === ts.SyntaxKind.TypeKeyword;

/** @param {ts.ImportClause | undefined} clause */
const clauseNames = (clause) => {
  if (!clause) return [];
  const bindings = clause.namedBindings;
  const typeOnly = isTypeOnlyClause(clause);
  /** @type {Array<Readonly<{ imported: string; name: string; typeOnly: boolean }>>} */
  const names = clause.name
    ? [
        {
          imported: "default",
          name: clause.name.text,
          typeOnly,
        },
      ]
    : [];
  if (bindings && ts.isNamespaceImport(bindings))
    return [...names, { imported: "*", name: bindings.name.text, typeOnly }];
  return [
    ...names,
    ...(bindings?.elements ?? []).map((element) => ({
      imported: (element.propertyName ?? element.name).text,
      name: element.name.text,
      typeOnly: typeOnly || element.isTypeOnly,
    })),
  ];
};

/**
 * Local name -> its module and imported name.
 * @param {ts.SourceFile} tree @returns {ReadonlyMap<string, ImportBinding>}
 */
export const importBindings = (tree) =>
  new Map(
    tree.statements.flatMap((statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier)
        ? clauseNames(statement.importClause).map(
            ({ imported, name, typeOnly }) => [
              name,
              {
                imported,
                module: /** @type {ts.StringLiteral} */ (
                  statement.moduleSpecifier
                ).text,
                typeOnly,
              },
            ],
          )
        : [],
    ),
  );

/** @param {ts.BindingName} name @returns {ReadonlyArray<string>} */
const boundNames = (name) =>
  ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((element) =>
        ts.isOmittedExpression(element) ? [] : boundNames(element.name),
      );

/** @param {ts.Node} node @returns {ReadonlyArray<string>} */
const declaredBy = (node) => {
  if (ts.isVariableDeclaration(node) || ts.isParameter(node))
    return boundNames(node.name);
  if (
    (ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isClassExpression(node)) &&
    node.name
  )
    return [node.name.text];
  return [];
};

/**
 * Names the file declares itself (variables, parameters, functions, classes
 * and imports), which shadow a global of the same name.
 * @param {ts.SourceFile} tree @returns {ReadonlySet<string>}
 */
export const declaredNames = (tree) =>
  new Set([
    ...importBindings(tree).keys(),
    ...nodesOf(tree).flatMap(declaredBy),
  ]);

/** A node inside a type annotation or query, up to its statement. @param {ts.Node} node @returns {boolean} */
export const isInsideType = (node) => {
  const { parent } = node;
  if (parent === undefined || ts.isStatement(parent) || ts.isSourceFile(parent))
    return false;
  return (
    ts.isTypeNode(parent) || ts.isTypeQueryNode(parent) || isInsideType(parent)
  );
};

/**
 * A bare identifier that reads a global: not a property name, a declared
 * name, an object key or a type, and not shadowed by a declaration.
 * @param {ts.Identifier} node @param {ReadonlySet<string>} declared
 */
export const readsGlobal = (node, declared) => {
  const { parent, text } = node;
  if (declared.has(text) || isInsideType(node)) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node)
    return false;
  if (
    (ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isBindingElement(parent)) &&
    parent.name === node
  )
    return false;
  return !(
    ts.isImportSpecifier(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent)
  );
};

/** A function's own name, or else the binding that holds it. @param {ts.Node} node @returns {string | undefined} */
export const functionName = (node) => {
  if (
    (ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isMethodDeclaration(node)) &&
    node.name &&
    ts.isIdentifier(node.name)
  )
    return node.name.text;
  const { parent } = node;
  return parent &&
    (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) &&
    ts.isIdentifier(parent.name)
    ? parent.name.text
    : undefined;
};

/** @param {SourceFile} source */
export const isTestCode = (source) =>
  source.name.test || source.directories.includes("testing");

/** A workspace `src/` file: not the site's framework tree, not a declaration. @param {SourceFile} source */
const isWorkspaceSource = (source) =>
  source.root === `${source.workspace}/src` && !source.name.declaration;

/** Application code: workspace `src/` without tests and test support. @param {SourceFile} source */
export const isApplicationSource = (source) =>
  isWorkspaceSource(source) && !isTestCode(source);

/** Tests and `testing/` support in a workspace `src/`. @param {SourceFile} source */
export const isTestSource = (source) =>
  isWorkspaceSource(source) && isTestCode(source);

/** Relative, `@/` alias or another `@maiaos/*` workspace: code this repository owns. @param {string} specifier */
export const isOwnedModule = (specifier) =>
  specifier.startsWith(".") ||
  specifier.startsWith("@/") ||
  specifier.startsWith("@maiaos/");
