import ts from "typescript";

/**
 * @typedef {Readonly<{ end: number; specifier: string; start: number }>} ModuleReference
 */

/** @param {ts.Node} node */
const isDynamicLoad = (node) =>
  ts.isCallExpression(node) &&
  (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(node.expression) && node.expression.text === "require"));

/** The string literal naming a module, for every import and re-export form. @param {ts.Node} node @returns {ts.Node | undefined} */
const moduleSpecifierOf = (node) => {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    return node.moduleSpecifier;
  if (
    ts.isImportEqualsDeclaration(node) &&
    ts.isExternalModuleReference(node.moduleReference)
  )
    return node.moduleReference.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
    return node.argument.literal;
  return isDynamicLoad(node)
    ? /** @type {ts.CallExpression} */ (node).arguments[0]
    : undefined;
};

/**
 * Module specifiers with the source range of their string literal, from a
 * syntax tree rather than a scanner, so `export * as` and type imports count.
 * @param {string} text @param {string} filename
 * @returns {ReadonlyArray<ModuleReference>}
 */
export const moduleReferences = (text, filename) => {
  const source = ts.createSourceFile(
    filename,
    text,
    ts.ScriptTarget.Latest,
    false,
  );
  /** @type {Array<ModuleReference>} */
  const references = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    const specifier = moduleSpecifierOf(node);
    if (specifier !== undefined && ts.isStringLiteralLike(specifier))
      references.push({
        end: specifier.getEnd(),
        specifier: specifier.text,
        start: specifier.getStart(source),
      });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return references;
};
