import { rmSync } from "node:fs";
import { join } from "node:path";

import { checkPolicyCarry, policyPath } from "../policy-carry.mjs";

import { commit, inRepository, lines, original, part } from "./fixture.mjs";

export const body = {
  adapter: "Event journal",
  allows: ["event-journal-reads/eventJournalTable"],
  reason: "The events module owns every read and write of the journal.",
};

/** @param {ReadonlyArray<string>} files @param {Record<string, unknown>} [changes] */
export const adapter = (files, changes = {}) => ({
  ...body,
  ...changes,
  files,
});

/**
 * A policy module built as `policy.mjs` is: the list of adapters, then the
 * code that reads it.
 * @param {ReadonlyArray<unknown>} adapters
 */
export const policyText = (adapters) =>
  [
    `const boundaryAdapters = ${JSON.stringify(adapters)}.map((entry) =>`,
    "  Object.freeze({ ...entry }),",
    ");",
    "export const effectBoundariesPolicy = Object.freeze({",
    "  boundaryAdapters: Object.freeze(boundaryAdapters),",
    "});",
    "const allowances = boundaryAdapters.reduce((byFile, { allows, files }) => {",
    "  files.forEach((file) => {",
    "    byFile.set(file, new Set([...(byFile.get(file) ?? []), ...allows]));",
    "  });",
    "  return byFile;",
    "}, new Map());",
    "export const isAllowedCapability = (file, capability) =>",
    "  allowances.get(file)?.has(capability) ?? false;",
    "",
  ].join("\n");

/** The original shrinks and a part appears in its folder. */
export const split = { [original]: lines(10), [part]: lines(10, "part") };

/**
 * A change to a policy that lists `before` at the base (none when the base
 * lacks the policy): the tree holds `after` (a list of adapters, or the module's
 * text) and writes `files`, then `change` runs, and `commit` records it all.
 * `git` stands in for the check's git, and `base` names the comparison base.
 * @typedef {Readonly<{
 *   after: ReadonlyArray<unknown> | string;
 *   base?: string;
 *   before?: ReadonlyArray<unknown>;
 *   change?: (root: string) => void;
 *   files?: Readonly<Record<string, string>>;
 *   git?: import("../baseline-splits.mjs").Git;
 *   more?: Readonly<Record<string, unknown>>;
 * }>} Change
 */

/**
 * The findings of a `change`.
 * @param {Change} change
 * @returns {Promise<ReadonlyArray<string>>}
 */
export const findingsOf = ({
  after,
  base = "base",
  before,
  change,
  files = split,
  git,
  more = {},
}) => {
  /** @type {Promise<ReadonlyArray<string>>} */
  let pending = Promise.resolve([]);
  inRepository(
    (root, write) => {
      Object.entries(files).forEach(([path, text]) => {
        write(path, text);
      });
      write(policyPath, typeof after === "string" ? after : policyText(after));
      change?.(root);
      commit(root);
      // The check has read the repository when it returns its promise.
      pending = checkPolicyCarry(root, base, git);
    },
    before === undefined ? more : { ...more, [policyPath]: policyText(before) },
  );
  return pending;
};

/** A `change` that deletes a file. @param {string} path */
export const removing = (path) => (/** @type {string} */ root) => {
  rmSync(join(root, path));
};

/** The finding for a file whose entry the base lacks, without its advice. @param {string} file */
export const lacking = (file) =>
  `${policyPath}: adapter "${body.adapter}" lists ${file}, an entry the base lacks`;

/** @param {Promise<ReadonlyArray<string>>} findings */
export const heads = async (findings) => {
  const found = await findings;
  return found.map((finding) => finding.split("; ")[0]);
};
