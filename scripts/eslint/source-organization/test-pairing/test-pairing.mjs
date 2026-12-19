import { policyLink } from "../policy/index.mjs";
import {
  fileKey,
  isExtensionSource,
  unreadableMessage,
  violation,
  withSiblings,
} from "../source-file/index.mjs";

/**
 * @typedef {import("../source-file/source-file.mjs").SourceFile} SourceFile
 * @typedef {import("../source-file/violation.mjs").RuleInput} RuleInput
 * @typedef {import("../source-file/violation.mjs").SourceRule} SourceRule
 * @typedef {import("../source-file/violation.mjs").Violation} Violation
 */

/** @param {SourceFile} source */
const scopeName = (source) => source.directories.at(-1) ?? "index";

/** @param {SourceFile} source */
const scopeWide = (source) =>
  source.name.stem === "index" || source.name.stem === scopeName(source);

/** @param {RuleInput} input @returns {ReadonlyArray<Violation>} */
const check = (input) => {
  const { source } = input;
  if (!source.name.test || scopeWide(source) || isExtensionSource(source))
    return [];
  return withSiblings(input, (siblings) => {
    const paired = siblings.some(
      ({ name }) =>
        !name.test && !name.declaration && name.stem === source.name.stem,
    );
    if (paired) return [];
    const file = fileKey(source);
    return violation(file, [
      {
        data: { file, scope: scopeName(source), stem: source.name.stem },
        messageId: "pair",
      },
    ]);
  });
};

/** @type {SourceRule} */
export const testPairing = {
  check,
  description:
    "A test sits beside the file it verifies (x.test.ts beside x.ts), or is the scope-wide <folder>.test.ts or index.test.ts.",
  messages: {
    pair: `{{file}} has no sibling {{stem}}.ts to verify; name it after the file it verifies or merge it into the scope-wide {{scope}}.test.ts (${policyLink("tests")}).`,
    unreadable: unreadableMessage,
  },
  name: "test-pairing",
};
