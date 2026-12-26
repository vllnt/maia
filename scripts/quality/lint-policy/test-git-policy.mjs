import ts from "typescript";

/**
 * Tests run Git through the isolated fixture helpers (`runIsolatedGit`,
 * `initializeFixtureRepository` and `runCommand({ isolatedGit: true })` in
 * scripts/lib/process.mjs) and no other way. A Git spawned directly inherits
 * GIT_DIR and GIT_INDEX_FILE from a hook and acts on the developer's
 * repository. Part of `pnpm lint:policy`; legacy findings sit in its
 * baseline, which shrinks and never grows.
 */

const testFilePattern = /\.(?:spec|test)\.[cm]?[jt]sx?$/u;
const gitLiteralPattern = /["'`]git["'` ]/u;
const spawnNamePattern = /^(?:exec|spawn)/u;

/**
 * The helper's own tests contrast isolated and unisolated Git on purpose.
 * @type {ReadonlySet<string>}
 */
const helperTests = new Set([
  "scripts/lib/testing/git-fixture-environment.test.mjs",
  "scripts/lib/process.test.mjs",
]);

export const testGitMessage =
  "tests run Git through runIsolatedGit or initializeFixtureRepository (scripts/lib/process.mjs), so a hook's GIT_* variables cannot reach another repository";

/** @param {ts.Node | undefined} node @returns {string | undefined} */
const literalText = (node) =>
  node !== undefined &&
  (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : undefined;

/** @param {string | undefined} text */
const isGitCommand = (text) =>
  text !== undefined && (text === "git" || text.startsWith("git "));

/** @param {ts.Expression} expression @returns {string} */
const calleeName = (expression) => {
  if (ts.isIdentifier(expression)) return expression.text;
  return ts.isPropertyAccessExpression(expression)
    ? `${calleeName(expression.expression)}.${expression.name.text}`
    : "";
};

/**
 * `spawnSync("git", …)`, `execFileSync("git", …)`, `exec("git status")`,
 * a promisified `execFile*` and Effect's `Command.make("git", …)`.
 * @param {ts.Node} node
 */
const spawnsGit = (node) => {
  if (!ts.isCallExpression(node)) return false;
  const name = calleeName(node.expression);
  const last = name.split(".").at(-1) ?? "";
  return (
    (spawnNamePattern.test(last) || name.endsWith("Command.make")) &&
    isGitCommand(literalText(node.arguments[0]))
  );
};

/** @param {ts.ObjectLiteralExpression} node @param {string} key */
const property = (node, key) =>
  node.properties.find(
    (candidate) =>
      ts.isPropertyAssignment(candidate) &&
      (ts.isIdentifier(candidate.name) || ts.isStringLiteral(candidate.name)) &&
      candidate.name.text === key,
  );

/**
 * Options such as `runCommand({ command: "git" })` without
 * `isolatedGit: true`.
 * @param {ts.Node} node
 */
const unisolatedGitOptions = (node) => {
  if (!ts.isObjectLiteralExpression(node)) return false;
  const command = property(node, "command");
  const isolated = property(node, "isolatedGit");
  return (
    command !== undefined &&
    ts.isPropertyAssignment(command) &&
    isGitCommand(literalText(command.initializer)) &&
    !(
      isolated !== undefined &&
      ts.isPropertyAssignment(isolated) &&
      isolated.initializer.kind === ts.SyntaxKind.TrueKeyword
    )
  );
};

/** @param {ts.Node} node @returns {boolean} */
const containsGitSpawn = (node) =>
  spawnsGit(node) ||
  unisolatedGitOptions(node) ||
  ts.forEachChild(node, (child) => containsGitSpawn(child) || undefined) ===
    true;

/**
 * @param {Readonly<{ content: string; path: string }>} entry
 * @returns {ReadonlyArray<string>}
 */
export const inspectTestGit = ({ content, path }) => {
  if (
    !testFilePattern.test(path) ||
    helperTests.has(path) ||
    !gitLiteralPattern.test(content)
  ) {
    return [];
  }
  const source = ts.createSourceFile(
    path,
    content,
    ts.ScriptTarget.Latest,
    false,
    path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  return containsGitSpawn(source) ? [`${path}: ${testGitMessage}`] : [];
};
