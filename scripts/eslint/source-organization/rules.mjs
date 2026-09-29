import { readdirSync } from "node:fs";
import { posix } from "node:path";

import ts from "typescript";

const sourceExtension = /\.(?:[cm]?[jt]sx?)$/u;
const testFile = /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/u;
const genericDirectory =
  /^(?:common|constants|helpers|shared|types|utils|__tests__|tests)$/iu;

/** @param {string} filename */
export const sourceLocation = (filename) => {
  const normalized = filename.replaceAll("\\", "/");
  const match = /(?:^|\/)((?:apps|packages|services)\/[^/]+)\/src\/(.+)$/u.exec(
    normalized,
  );
  if (match) return { file: match[2] ?? "", workspace: match[1] ?? "" };
  const site = /(?:^|\/)apps\/site\/((?:app|components|lib)\/.+)$/u.exec(
    normalized,
  );
  return site ? { file: site[1] ?? "", workspace: "apps/site" } : undefined;
};

/** @param {string} workspace @param {string} file */
const frameworkEntry = (workspace, file) =>
  (workspace === "apps/client" &&
    /^app\/(?:[^/]+\/)*(?:index|_layout|\+not-found)\.tsx$/u.test(file)) ||
  (workspace === "apps/site" &&
    /^app\/(?:[^/]+\/)*(?:page|layout|template|loading|error|global-error|not-found|default|route|robots|sitemap|manifest|opengraph-image|twitter-image|icon|apple-icon)\.[jt]sx?$/u.test(
      file,
    ));

/** @param {string} text @param {string} filename */
export const exportOnly = (text, filename) => {
  const source = ts.createSourceFile(
    filename,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  return source.statements.every(
    (statement) =>
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.exportClause !== undefined &&
      ts.isNamedExports(statement.exportClause) &&
      statement.exportClause.elements.length > 0,
  );
};

/** @param {string} filename @param {(message: string) => void} report */
const inspectSiblings = (filename, report) => {
  const directory = posix.dirname(filename.replaceAll("\\", "/"));
  try {
    const entries = readdirSync(directory, { withFileTypes: true });
    if (testFile.test(filename)) {
      if (
        !entries.some(
          (entry) =>
            entry.isFile() &&
            sourceExtension.test(entry.name) &&
            !testFile.test(entry.name),
        )
      )
        report("orphan");
      return;
    }
    if (!entries.some((entry) => entry.isFile() && entry.name === "index.ts"))
      report("entry");
    if (!entries.some((entry) => entry.isFile() && testFile.test(entry.name)))
      report("tests");
  } catch {
    report("unreadable");
  }
};

/** @param {import("eslint").Rule.RuleContext} context @param {import("eslint").AST.Program} node */
const inspectProgram = (context, node) => {
  const filename = context.physicalFilename;
  const location = sourceLocation(filename);
  if (!location || !sourceExtension.test(filename)) return;
  const { file, workspace } = location;
  const basename = posix.basename(file);
  const directories = file.split("/").slice(0, -1);
  const routeEntry = frameworkEntry(workspace, file);
  /** @param {string} messageId */
  const report = (messageId) => {
    context.report({ messageId, node });
  };
  if (
    !routeEntry &&
    directories.some((directory) => genericDirectory.test(directory))
  )
    report("generic");
  if (directories.length === 0 && !["index.test.ts", "index.ts"].includes(file))
    report("flat");
  if (basename === "index.ts" && !exportOnly(context.sourceCode.text, filename))
    report("exports");
  if (basename === "index.ts" || routeEntry) return;
  if (
    !testFile.test(file) &&
    (/^bin\/[^/]+$/u.test(file) || /(?:^|\/)testing\/[^/]+$/u.test(file))
  )
    return;
  inspectSiblings(filename, report);
};

/** @type {import("eslint").Rule.RuleModule} */
const layout = {
  create(context) {
    return {
      ["Program"]: (node) => {
        inspectProgram(context, node);
      },
    };
  },
  meta: {
    messages: {
      entry: "Implementation scopes require a sibling index.ts public entry.",
      exports:
        "index.ts must contain only explicit named re-exports from module sources.",
      flat: "Move source into its owning scope; only index.ts and index.test.ts belong at src root.",
      generic:
        "Use an owning scope, not a generic directory or separate test bucket.",
      orphan:
        "Tests require a directly sibling implementation source or index.ts public entry.",
      tests:
        "Implementation scopes require a directly colocated .test or .spec source file.",
      unreadable:
        "Cannot inspect scope directory; source organization fails closed.",
    },
    schema: [],
    type: "problem",
  },
};

/**
 * Additive rules: preserves the shared profile's severity and ignores.
 * @type {import("eslint").Linter.Config}
 */
export const sourceOrganization = {
  files: ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
  plugins: { ["maia-source"]: { rules: { layout } } },
  rules: { ["maia-source/layout"]: "error" },
};
