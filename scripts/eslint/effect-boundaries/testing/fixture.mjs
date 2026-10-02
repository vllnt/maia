import { describeSourceFile } from "../../source-organization/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxRule} SyntaxRule
 * @typedef {import("../../source-organization/source-file/source-file.mjs").FileSystem} FileSystem
 */

/** Syntax rules read the text and nothing else; any disk access fails the fixture. @type {FileSystem} */
const noFileSystem = {
  readDirectory: () => {
    throw new Error("A syntax rule must not read directories.");
  },
  stat: () => {
    throw new Error("A syntax rule must not stat paths.");
  },
};

/** @param {string} template @param {Readonly<Record<string, string>>} [data] */
const render = (template, data = {}) =>
  template.replaceAll(
    /\{\{\s*(\w+)\s*\}\}/gu,
    (_, /** @type {string} */ name) => String(data[name]),
  );

/**
 * Runs a rule on `text` as the repository file `file`, without ESLint or a
 * baseline; returns one `messageId@line` per report.
 * @param {SyntaxRule} rule @param {string} file @param {string} text
 */
export const reportsOf = (rule, file, text) => {
  const source = describeSourceFile(`/fixture/${file}`);
  if (!source) throw new Error(`${file} is not a covered source file.`);
  return rule
    .check({ fileSystem: noFileSystem, source, text })
    .flatMap(({ reports }) =>
      reports.map(
        ({ loc, messageId }) => `${messageId}@${String(loc?.start.line ?? 0)}`,
      ),
    );
};

/**
 * The rendered messages of the reports, for wording checks.
 * @param {SyntaxRule} rule @param {string} file @param {string} text
 */
export const messagesOf = (rule, file, text) => {
  const source = describeSourceFile(`/fixture/${file}`);
  if (!source) throw new Error(`${file} is not a covered source file.`);
  return rule
    .check({ fileSystem: noFileSystem, source, text })
    .flatMap(({ reports }) =>
      reports.map(({ data, messageId }) =>
        render(rule.messages[messageId] ?? messageId, data),
      ),
    );
};

/** An application file path in a fixture package. @param {string} [name] */
export const applicationFile = (name = "orders/reader.ts") =>
  `packages/example/src/${name}`;

/** A test file path in a fixture package. @param {string} [name] */
export const testFile = (name = "orders/reader.test.ts") =>
  `packages/example/src/${name}`;
