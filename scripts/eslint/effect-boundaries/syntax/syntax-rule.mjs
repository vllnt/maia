import { fileKey, violation } from "../../source-organization/index.mjs";

import { parseSyntax } from "./syntax.mjs";

/**
 * @typedef {import("typescript").SourceFile} Tree
 * @typedef {import("../../source-organization/source-file/source-file.mjs").SourceFile} SourceFile
 * @typedef {import("../../source-organization/source-file/violation.mjs").Report} Report
 * @typedef {import("../../source-organization/source-file/violation.mjs").SourceRule} SourceRule
 * @typedef {Readonly<{ source: SourceFile; text: string; tree: Tree }>} SyntaxInput
 * @typedef {Readonly<{
 *   description: string;
 *   inspect: (input: SyntaxInput) => ReadonlyArray<Report>;
 *   messages: Readonly<Record<string, string>>;
 *   name: string;
 * }>} SyntaxRuleDefinition
 * @typedef {SourceRule & Readonly<{ inspect: SyntaxRuleDefinition["inspect"] }>} SyntaxRule
 */

/**
 * A source rule over the TypeScript syntax tree, keyed per file like the
 * source-organization rules: `applies` picks the files it covers and
 * `exempts` drops the reports an allow-list admits for a file.
 * @param {SyntaxRuleDefinition & Readonly<{
 *   applies: (source: SourceFile) => boolean;
 *   exempts?: (file: string, messageId: string) => boolean;
 * }>} definition
 * @returns {SyntaxRule}
 */
export const syntaxRule = ({
  applies,
  description,
  exempts = () => false,
  inspect,
  messages,
  name,
}) => ({
  check: ({ source, text }) => {
    if (!applies(source)) return [];
    const file = fileKey(source);
    const tree = parseSyntax(source.filename, text);
    return violation(
      file,
      inspect({ source, text, tree }).filter(
        ({ messageId }) => !exempts(file, messageId),
      ),
    );
  },
  description,
  inspect,
  messages,
  name,
});
