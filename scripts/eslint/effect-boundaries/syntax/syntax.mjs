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

/** @type {WeakMap<ts.SourceFile, ReadonlyArray<ts.Node>>} */
const sourceNodes = new WeakMap();

/** @param {ts.Node} root */
const descendantsOf = (root) => {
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

/** Descendants in depth-first order, shared per immutable source root. @param {ts.Node} root @returns {ReadonlyArray<ts.Node>} */
export const nodesOf = (root) => {
  if (!ts.isSourceFile(root)) return descendantsOf(root);
  const cached = sourceNodes.get(root);
  if (cached !== undefined) return cached;
  const nodes = Object.freeze(descendantsOf(root));
  sourceNodes.set(root, nodes);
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
 * The bindings one statement imports: `import ... from` or
 * `import x = require(...)`, which binds the whole module.
 * @param {ts.Statement} statement
 * @returns {ReadonlyArray<readonly [string, ImportBinding]>}
 */
const statementBindings = (statement) => {
  if (
    ts.isImportEqualsDeclaration(statement) &&
    ts.isExternalModuleReference(statement.moduleReference) &&
    ts.isStringLiteral(statement.moduleReference.expression)
  )
    return [
      [
        statement.name.text,
        {
          imported: "*",
          module: statement.moduleReference.expression.text,
          typeOnly: statement.isTypeOnly,
        },
      ],
    ];
  if (
    !ts.isImportDeclaration(statement) ||
    !ts.isStringLiteral(statement.moduleSpecifier)
  )
    return [];
  const module = statement.moduleSpecifier.text;
  return clauseNames(statement.importClause).map(
    ({ imported, name, typeOnly }) => [name, { imported, module, typeOnly }],
  );
};

/**
 * Local name -> its module and imported name.
 * @param {ts.SourceFile} tree @returns {ReadonlyMap<string, ImportBinding>}
 */
export const importBindings = (tree) =>
  new Map(tree.statements.flatMap(statementBindings));

/** @param {ts.BindingName} name @returns {ReadonlyArray<string>} */
const boundNames = (name) =>
  ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((element) =>
        ts.isOmittedExpression(element) ? [] : boundNames(element.name),
      );

/** A scope that `var`, parameters and function names belong to. @param {ts.Node} node */
const isFunctionScope = (node) =>
  ts.isFunctionLike(node) ||
  ts.isSourceFile(node) ||
  ts.isModuleBlock(node) ||
  ts.isClassStaticBlockDeclaration(node);

/** A scope that `let`, `const`, classes and catch bindings belong to. @param {ts.Node} node */
const isBlockScope = (node) =>
  isFunctionScope(node) ||
  ts.isBlock(node) ||
  ts.isCaseBlock(node) ||
  ts.isCatchClause(node) ||
  ts.isForStatement(node) ||
  ts.isForInStatement(node) ||
  ts.isForOfStatement(node);

/** The nearest ancestor that satisfies the predicate. @param {ts.Node} node @param {(node: ts.Node) => boolean} predicate @returns {ts.Node | undefined} */
const enclosing = (node, predicate) =>
  node.parent === undefined || predicate(node.parent)
    ? node.parent
    : enclosing(node.parent, predicate);

/** @param {ts.VariableDeclaration} node */
const variableScope = (node) =>
  ts.isVariableDeclarationList(node.parent) &&
  (node.parent.flags & ts.NodeFlags.BlockScoped) === 0
    ? enclosing(node, isFunctionScope)
    : enclosing(node, isBlockScope);

/**
 * The names a node declares and the scope each one belongs to.
 * @param {ts.Node} node
 * @returns {ReadonlyArray<readonly [string, ts.Node | undefined]>}
 */
export const declarations = (node) => {
  if (ts.isVariableDeclaration(node))
    return boundNames(node.name).map((name) => [name, variableScope(node)]);
  if (ts.isParameter(node))
    return boundNames(node.name).map((name) => [name, node.parent]);
  if (
    (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
    node.name
  )
    return [[node.name.text, enclosing(node, isBlockScope)]];
  return (ts.isFunctionExpression(node) || ts.isClassExpression(node)) &&
    node.name
    ? [[node.name.text, node]]
    : [];
};

/**
 * @typedef {ReadonlyMap<string, ReadonlySet<ts.Node>>} BindingScopes
 */

/**
 * Every value name the file binds (variables, parameters, functions,
 * classes, catch bindings and imports) with the scopes that bind it.
 * @param {ts.SourceFile} tree @returns {BindingScopes}
 */
export const bindingScopes = (tree) => {
  /** @type {Map<string, Set<ts.Node>>} */
  const scopes = new Map();
  [
    ...[...importBindings(tree).keys()].map(
      (name) => /** @type {const} */ ([name, tree]),
    ),
    ...nodesOf(tree).flatMap(declarations),
  ].forEach(([name, scope]) => {
    if (scope === undefined) return;
    scopes.set(name, new Set([...(scopes.get(name) ?? []), scope]));
  });
  return scopes;
};

/** @typedef {Readonly<{ declaration: ts.Node; scope: ts.Node }>} Binding */

/**
 * Every declaration in the file (variables, parameters, functions, classes,
 * catch), grouped by the name it binds; imports are not included.
 * @param {ts.SourceFile} tree @returns {ReadonlyMap<string, ReadonlyArray<Binding>>}
 */
export const bindingsByName = (tree) => {
  /** @type {Map<string, Array<Binding>>} */
  const byName = new Map();
  nodesOf(tree).forEach((declaration) => {
    declarations(declaration).forEach(([name, scope]) => {
      if (scope !== undefined)
        byName.set(name, [...(byName.get(name) ?? []), { declaration, scope }]);
    });
  });
  return byName;
};

/**
 * The declaration the name at `use` resolves to, through the nearest scope
 * that declares it; none when no scope declares it or the nearest one
 * declares it twice.
 * @param {ts.Identifier} use @param {ReadonlyMap<string, ReadonlyArray<Binding>>} byName
 * @returns {Binding | undefined}
 */
export const nearestBinding = (use, byName) => {
  const candidates = byName.get(use.text) ?? [];
  /** @param {ts.Node | undefined} scope @returns {Binding | undefined} */
  const resolve = (scope) => {
    if (scope === undefined) return;
    const here = candidates.filter((binding) => binding.scope === scope);
    if (here.length === 0) return resolve(scope.parent);
    return here.length === 1 ? here[0] : undefined;
  };
  return resolve(use.parent);
};

/**
 * Whether `name` at `node` resolves to a binding of the file rather than a
 * global: some scope around the node binds it.
 * @param {ts.Node} node @param {string} name @param {BindingScopes} scopes
 * @returns {boolean}
 */
export const isShadowed = (node, name, scopes) => {
  const declaring = scopes.get(name);
  if (declaring === undefined) return false;
  /** @param {ts.Node | undefined} current @returns {boolean} */
  const within = (current) =>
    current !== undefined && (declaring.has(current) || within(current.parent));
  return within(node.parent);
};

/** A node inside a type annotation or query, up to its statement. @param {ts.Node} node @returns {boolean} */
export const isInsideType = (node) => {
  const { parent } = node;
  if (parent === undefined || ts.isStatement(parent) || ts.isSourceFile(parent))
    return false;
  return (
    ts.isTypeNode(parent) || ts.isTypeQueryNode(parent) || isInsideType(parent)
  );
};

/** The identifier names a declaration, key, label or import, not a value. @param {ts.Identifier} node */
const isNameSlot = (node) => {
  const { parent } = node;
  // `{ fetch }` reads `fetch`; a label names nothing a program reads.
  if (ts.isShorthandPropertyAssignment(parent)) return false;
  if (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent))
    return true;
  return (
    ("name" in parent && parent.name === node) ||
    ("propertyName" in parent && parent.propertyName === node)
  );
};

/**
 * A bare identifier that reads a global: a value, not a name, key, label or
 * type, and not bound by any scope around it.
 * @param {ts.Identifier} node @param {BindingScopes} scopes
 */
export const readsGlobal = (node, scopes) =>
  !isNameSlot(node) &&
  !isInsideType(node) &&
  !isShadowed(node, node.text, scopes);

/**
 * `name` as the global object: the bare identifier where nothing shadows it,
 * or `globalThis.name`, `window.name` or `self.name`.
 * @param {ts.Node} node @param {string} name @param {BindingScopes} scopes
 */
export const isGlobalObject = (node, name, scopes) =>
  (ts.isIdentifier(node) &&
    node.text === name &&
    !isShadowed(node, name, scopes)) ||
  isGlobalMember(node, name);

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

/** A workspace `src/` file, or one in an extension's folder: not a declaration. @param {SourceFile} source */
const isWorkspaceSource = (source) =>
  (source.root === `${source.workspace}/src` ||
    source.workspace === "extensions") &&
  !source.name.declaration;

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
