import { policyLink } from "../policy/index.mjs";
import {
  fileKey,
  isFrameworkEntry,
  subjectOf,
  violation,
} from "../source-file/index.mjs";

/**
 * @typedef {import("../source-file/source-file.mjs").SourceFile} SourceFile
 * @typedef {import("../source-file/violation.mjs").RuleInput} RuleInput
 * @typedef {import("../source-file/violation.mjs").SourceRule} SourceRule
 * @typedef {import("../source-file/violation.mjs").Violation} Violation
 */

/** @param {SourceFile} source @param {string} folder */
const suggestedName = ({ basename, name }, folder) => {
  const subject = subjectOf(name.stem);
  const hook = subject === name.stem ? "" : "use-";
  return `${hook}${subject.slice(folder.length + 1)}${basename.slice(name.stem.length)}`;
};

/** @param {RuleInput} input @returns {ReadonlyArray<Violation>} */
const check = ({ source }) => {
  const folder = source.directories.at(-1);
  if (
    folder === undefined ||
    isFrameworkEntry(source) ||
    !subjectOf(source.name.stem).startsWith(`${folder}-`)
  )
    return [];
  const file = fileKey(source);
  return violation(file, [
    {
      data: { file, suggestion: suggestedName(source, folder) },
      messageId: "rename",
    },
  ]);
};

/** @type {SourceRule} */
export const noStutter = {
  check,
  description:
    "A file does not repeat its folder name; only the scope's main <folder>.ts may.",
  messages: {
    rename: `Rename {{file}} to {{suggestion}} in the same folder; the folder already names the scope, and only its main file is <folder>.ts (${policyLink("naming")}).`,
  },
  name: "no-stutter",
};
