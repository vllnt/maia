import { policyLink, sourceOrganizationPolicy } from "../policy/index.mjs";
import { scopeKey, violation } from "../source-file/index.mjs";

/**
 * @typedef {import("../source-file/violation.mjs").RuleInput} RuleInput
 * @typedef {import("../source-file/violation.mjs").SourceRule} SourceRule
 * @typedef {import("../source-file/violation.mjs").Violation} Violation
 */

const limit = sourceOrganizationPolicy.maximumFolderDepth;

/** @param {RuleInput} input @returns {ReadonlyArray<Violation>} */
const check = ({ source }) => {
  if (source.directories.length <= limit) return [];
  const folder = scopeKey(source, limit + 1);
  return violation(folder, [
    { data: { folder, limit: String(limit) }, messageId: "flatten" },
  ]);
};

/** @type {SourceRule} */
export const maxDepth = {
  check,
  description:
    "Source files sit at most the policy's folder depth below the source root.",
  messages: {
    flatten: `{{folder}} is nested deeper than {{limit}} folder levels below the source root; merge or lift its scopes (${policyLink("subScopes")}).`,
  },
  name: "max-depth",
};
