import { policyLink, sourceOrganizationPolicy } from "../policy/index.mjs";
import {
  implementationStems,
  isImplementation,
  scopeKey,
  subjectOf,
  unreadableMessage,
  violation,
  withSiblings,
} from "../source-file/index.mjs";

/**
 * @typedef {import("../source-file/violation.mjs").RuleInput} RuleInput
 * @typedef {import("../source-file/violation.mjs").SourceRule} SourceRule
 * @typedef {import("../source-file/violation.mjs").Violation} Violation
 */

const { minimumPrefixCluster, prefixWords } = sourceOrganizationPolicy;

/** The first `prefixWords` kebab words of a module's subject; undefined for shorter names. @param {string} stem */
export const prefixOf = (stem) => {
  const words = subjectOf(stem).split("-");
  return words.length >= prefixWords
    ? words.slice(0, prefixWords).join("-")
    : undefined;
};

/** @param {RuleInput} input @returns {ReadonlyArray<Violation>} */
const check = (input) => {
  const { source } = input;
  const prefix = isImplementation(source)
    ? prefixOf(source.name.stem)
    : undefined;
  if (prefix === undefined) return [];
  return withSiblings(input, (siblings) => {
    const count = [...implementationStems(siblings)].filter(
      (stem) => prefixOf(stem) === prefix,
    ).length;
    if (count < minimumPrefixCluster) return [];
    const folder = scopeKey(source);
    return violation(
      `${folder}/${prefix}-*`,
      [{ data: { count: String(count), folder, prefix }, messageId: "group" }],
      count,
    );
  });
};

/** @type {SourceRule} */
export const prefixCluster = {
  check,
  description:
    "Sibling implementation files that share their first kebab words form a sub-scope folder.",
  messages: {
    group: `Group the {{count}} files named {{prefix}}-* (or use-{{prefix}}-* for hooks) in {{folder}} into a {{prefix}}/ sub-scope and drop the repeated prefix from their names (${policyLink("subScopes")}).`,
    unreadable: unreadableMessage,
  },
  name: "prefix-cluster",
};
