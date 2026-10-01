import { policyLink, sourceOrganizationPolicy } from "../policy/index.mjs";
import { isRouteSegment, scopeKey, violation } from "../source-file/index.mjs";

/**
 * @typedef {import("../source-file/source-file.mjs").SourceFile} SourceFile
 * @typedef {import("../source-file/violation.mjs").RuleInput} RuleInput
 * @typedef {import("../source-file/violation.mjs").SourceRule} SourceRule
 * @typedef {import("../source-file/violation.mjs").Violation} Violation
 */

const kebabCase = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
/**
 * Expo and Next URL segments: (group), [param], [...rest], [[...optional]],
 * @slot, _private, (.)intercepted and dotted names such as llms.txt.
 */
const routeSegment =
  /^(?:\([a-z0-9-]+\)|(?:\(\.{1,3}\))+[a-z0-9]+(?:-[a-z0-9]+)*|\[{1,2}(?:\.{3})?[A-Za-z0-9_-]+\]{1,2}|[@_][a-z0-9]+(?:-[a-z0-9]+)*|[a-z0-9]+(?:[.-][a-z0-9]+)*)$/u;
const genericFolders = new Set(sourceOrganizationPolicy.genericFolderNames);

/** @param {string} name */
export const toKebabCase = (name) =>
  name
    .replaceAll(/([a-z0-9])([A-Z])/gu, "$1-$2")
    .replaceAll(/[^A-Za-z0-9]+/gu, "-")
    .replaceAll(/^-|-$/gu, "")
    .toLowerCase();

/** The layout rule already reports generic folders. @param {SourceFile} source @param {string} folder @param {number} index */
const acceptable = (source, folder, index) =>
  genericFolders.has(folder.toLowerCase()) ||
  (isRouteSegment(source, index)
    ? routeSegment.test(folder)
    : kebabCase.test(folder));

/** @param {RuleInput} input @returns {ReadonlyArray<Violation>} */
const check = ({ source }) =>
  source.directories.flatMap((folder, index) => {
    if (acceptable(source, folder, index)) return [];
    const key = scopeKey(source, index + 1);
    return violation(key, [
      {
        data: { folder: key, suggestion: toKebabCase(folder) },
        messageId: "rename",
      },
    ]);
  });

/** @type {SourceRule} */
export const folderCase = {
  check,
  description:
    "Folder names are kebab-case; framework route segments keep their URL syntax.",
  messages: {
    rename: `Rename folder {{folder}} to kebab-case, for example {{suggestion}}/ (${policyLink("naming")}).`,
  },
  name: "folder-case",
};
