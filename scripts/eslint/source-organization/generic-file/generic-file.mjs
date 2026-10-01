import { policyLink, sourceOrganizationPolicy } from "../policy/index.mjs";
import { fileKey, violation } from "../source-file/index.mjs";

/**
 * @typedef {import("../source-file/violation.mjs").RuleInput} RuleInput
 * @typedef {import("../source-file/violation.mjs").SourceRule} SourceRule
 * @typedef {import("../source-file/violation.mjs").Violation} Violation
 */

const genericNames = new Set(sourceOrganizationPolicy.genericFileNames);

/** @param {RuleInput} input @returns {ReadonlyArray<Violation>} */
const check = ({ source }) =>
  genericNames.has(source.name.stem.toLowerCase())
    ? violation(fileKey(source), [
        { data: { file: fileKey(source) }, messageId: "rename" },
      ])
    : [];

/** @type {SourceRule} */
export const genericFile = {
  check,
  description:
    "File names describe a responsibility, not a generic bucket such as types or utils.",
  messages: {
    rename: `Rename {{file}} after the responsibility it owns and move each declaration beside its owner (${policyLink("naming")}).`,
  },
  name: "generic-file",
};
