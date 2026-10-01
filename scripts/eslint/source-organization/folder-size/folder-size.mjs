import { policyLink, sourceOrganizationPolicy } from "../policy/index.mjs";
import {
  implementationStems,
  isImplementation,
  scopeKey,
  unreadableMessage,
  violation,
  withSiblings,
} from "../source-file/index.mjs";

/**
 * @typedef {import("../source-file/violation.mjs").RuleInput} RuleInput
 * @typedef {import("../source-file/violation.mjs").SourceRule} SourceRule
 * @typedef {import("../source-file/violation.mjs").Violation} Violation
 */

const limit = sourceOrganizationPolicy.maximumImplementationFiles;

/** @param {RuleInput} input @returns {ReadonlyArray<Violation>} */
const check = (input) => {
  const { source } = input;
  if (!isImplementation(source)) return [];
  return withSiblings(input, (siblings) => {
    const count = implementationStems(siblings).size;
    if (count <= limit) return [];
    const folder = scopeKey(source);
    return violation(
      folder,
      [
        {
          data: { count: String(count), folder, limit: String(limit) },
          messageId: "split",
        },
      ],
      count,
    );
  });
};

/** @type {SourceRule} */
export const folderSize = {
  check,
  description:
    "A folder holds at most the policy's number of implementation files; tests, index.ts, declarations and testing/ support do not count.",
  messages: {
    split: `{{folder}} holds {{count}} implementation files; split it into sub-scopes of at most {{limit}} by responsibility (${policyLink("subScopes")}).`,
    unreadable: unreadableMessage,
  },
  name: "folder-size",
};
