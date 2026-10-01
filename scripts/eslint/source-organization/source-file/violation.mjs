import { policyLink } from "../policy/index.mjs";

import { scopeKey, siblingSources } from "./source-file.mjs";

/**
 * @typedef {import("./source-file.mjs").FileSystem} FileSystem
 * @typedef {import("./source-file.mjs").SourceFile} SourceFile
 * @typedef {Readonly<{ column: number; line: number }>} Position
 * @typedef {Readonly<{
 *   data?: Readonly<Record<string, string>>;
 *   loc?: Readonly<{ end: Position; start: Position }>;
 *   messageId: string;
 * }>} Report
 * @typedef {Readonly<{
 *   count: number;
 *   key: string;
 *   reports: ReadonlyArray<Report>;
 *   suppressible: boolean;
 * }>} Violation
 * @typedef {Readonly<{ fileSystem: FileSystem; source: SourceFile; text: string }>} RuleInput
 * @typedef {Readonly<{
 *   check: (input: RuleInput) => ReadonlyArray<Violation>;
 *   description: string;
 *   messages: Readonly<Record<string, string>>;
 *   name: string;
 * }>} SourceRule
 */

export const unreadableMessage = `Cannot read {{directory}}; make it readable, because source organization fails closed (${policyLink("enforcement")}).`;

/**
 * One baseline entry: `count` occurrences of a rule at `key`, a repository
 * path to a file, folder or folder prefix.
 * @param {string} key @param {ReadonlyArray<Report>} reports @param {number} [count]
 * @returns {ReadonlyArray<Violation>}
 */
export const violation = (key, reports, count = reports.length) =>
  reports.length === 0 ? [] : [{ count, key, reports, suppressible: true }];

/** @param {SourceFile} source @returns {Violation} */
export const unreadable = (source) => ({
  count: 1,
  key: scopeKey(source),
  reports: [{ data: { directory: scopeKey(source) }, messageId: "unreadable" }],
  suppressible: false,
});

/** @param {RuleInput} input */
const readSiblings = ({ fileSystem, source }) => {
  try {
    return { siblings: siblingSources(source, fileSystem) };
  } catch {
    return;
  }
};

/**
 * Runs a directory-dependent check; an unreadable directory is a violation
 * that no baseline entry can suppress.
 * @param {RuleInput} input
 * @param {(siblings: ReadonlyArray<SourceFile>) => ReadonlyArray<Violation>} inspect
 * @param {ReadonlyArray<Violation>} [independent] violations found without the directory
 * @returns {ReadonlyArray<Violation>}
 */
export const withSiblings = (input, inspect, independent = []) => {
  const result = readSiblings(input);
  return result
    ? inspect(result.siblings)
    : [...independent, unreadable(input.source)];
};
