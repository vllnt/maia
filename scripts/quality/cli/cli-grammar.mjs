import console from "node:console";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { listTreeSourcePaths } from "../registry/registry-parity.mjs";

/**
 * CLI grammar lint (CLI-1a): every `maia` option follows one grammar. A
 * finding reads `file:line: [rule] message`, names the fix, and any finding
 * exits 1. The rules:
 *
 * - `concept-spelling`: one concept has one option name (`CONCEPTS`). A usage
 *   that spells it another way names both spellings. A usage that lists the
 *   other spelling beside the canonical one documents it as an alias, as
 *   `[--title <text> | --name <text>]` does, and passes.
 * - `stdin-suffix`: an option that reads standard input ends in `-stdin`
 *   after the name of the input, as in `--prompt-stdin`.
 * - `short-flag`: a short option is one letter.
 * - `flag-case`: a long option is lowercase kebab-case.
 *
 * The usages come from the command tree's feature fragments, read as source so
 * that the check runs before any build; the CLI's `grammar-lint` test proves
 * that they are the usages `treeUsages()` returns. The lint covers the `maia` binary: the
 * `maia-node` usages are not in the typed command tree. A renamed option stays
 * accepted as a deprecated alias in its command's option parser for one
 * canary, so a usage never lists the old spelling.
 */

/**
 * One concept, its canonical option and the other spellings it must not have.
 * Add a second spelling found in review to `synonyms`.
 * @type {ReadonlyArray<Readonly<{ canonical: string; concept: string; synonyms: ReadonlyArray<string> }>>}
 */
export const CONCEPTS = [
  {
    canonical: "--harness",
    concept: "the harness",
    synonyms: ["--executor", "--executor-id", "--harness-id", "--vendor"],
  },
  {
    canonical: "--owner",
    concept: "the owner",
    synonyms: ["--owned-by", "--owner-actor", "--owner-principal"],
  },
  {
    canonical: "--node",
    concept: "the Node target",
    synonyms: ["--node-name", "--on-node", "--remote-node", "--target-node"],
  },
  {
    canonical: "--effort",
    concept: "the reasoning level",
    synonyms: [
      "--reasoning",
      "--reasoning-effort",
      "--reasoning-level",
      "--thinking",
      "--thinking-level",
    ],
  },
  {
    canonical: "--text",
    concept: "inline text",
    synonyms: ["--content", "--message", "--message-text"],
  },
];

/** @typedef {Readonly<{ usage: string; where: string }>} TreeUsage */

const kebabOption = /^--[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const stdinOption = /^--[a-z][a-z0-9]*(?:-[a-z0-9]+)*-stdin$/u;
const shortOption = /^-[A-Za-z]$/u;
const placeholder = /<[^<>]*>/gu;
const optionToken = /(?<![\w<>.-])(--?[A-Za-z][\w-]*)/gu;
const pathWord = /^[a-z][a-z0-9-]*$/u;

/** A usage without its value placeholders, which nest as in `<id|claude:<id>>`. @param {string} usage @returns {string} */
const withoutPlaceholders = (usage) => {
  const next = usage.replaceAll(placeholder, "");
  return next === usage ? usage : withoutPlaceholders(next);
};

/** Every option of a usage, short and long, repeats kept, in order. @param {string} usage */
export const optionOccurrences = (usage) =>
  [...withoutPlaceholders(usage).matchAll(optionToken)].map(
    (match) => match[1] ?? "",
  );

/** The distinct options of a usage, in order. @param {string} usage */
export const optionsOf = (usage) => [...new Set(optionOccurrences(usage))];

/** The leading path words of a usage, as a person types them. @param {string} usage */
export const commandOf = (usage) => {
  const words = usage.split(" ");
  const end = words.findIndex((word) => !pathWord.test(word));
  return ["maia", ...words.slice(0, end === -1 ? words.length : end)].join(" ");
};

/** @param {string} option */
const toKebab = (option) =>
  option
    .replaceAll(/([a-z\d])([A-Z])/gu, "$1-$2")
    .replaceAll("_", "-")
    .toLowerCase();

/**
 * @param {TreeUsage} entry @param {string} rule @param {string} message
 */
const finding = ({ usage, where }, rule, message) =>
  `${where}: [${rule}] ${commandOf(usage)}: ${message}`;

/**
 * @param {TreeUsage} entry @param {ReadonlyArray<string>} options
 * @returns {ReadonlyArray<string>}
 */
const spellingFindings = (entry, options) =>
  CONCEPTS.flatMap(({ canonical, concept, synonyms }) =>
    options.includes(canonical)
      ? []
      : options
          .filter((option) => synonyms.includes(option))
          .map((option) =>
            finding(
              entry,
              "concept-spelling",
              `"${option}" and "${canonical}" both name ${concept}; spell it "${canonical}", or list "${option}" beside "${canonical}" in this usage as a documented alias`,
            ),
          ),
  );

/**
 * The rules of one option's shape: when an option breaks it, and the message
 * that names the fix.
 * @type {ReadonlyArray<Readonly<{ broken: (option: string) => boolean; message: (option: string) => string; rule: string }>>}
 */
const SHAPE_RULES = [
  {
    broken: (option) => /^-[A-Za-z]{2,}$/u.test(option),
    message: (option) =>
      `"${option}" is a multi-letter short flag; a short flag is one letter, so spell the option as a long "--<name>"`,
    rule: "short-flag",
  },
  {
    broken: (option) => option.startsWith("--") && !kebabOption.test(option),
    message: (option) =>
      `"${option}" is not lowercase kebab-case; spell it "${toKebab(option)}"`,
    rule: "flag-case",
  },
  {
    broken: (option) => /stdin/iu.test(option) && !stdinOption.test(option),
    message: (option) =>
      `"${option}" reads standard input without the "-stdin" suffix; spell it "--<input>-stdin", as in "--prompt-stdin"`,
    rule: "stdin-suffix",
  },
];

/**
 * @param {TreeUsage} entry @param {string} option
 * @returns {ReadonlyArray<string>}
 */
const shapeFindings = (entry, option) =>
  SHAPE_RULES.filter(({ broken }) => broken(option)).map(({ message, rule }) =>
    finding(entry, rule, message(option)),
  );

/**
 * Pure: every finding of the usages, in tree order.
 * @param {ReadonlyArray<TreeUsage>} usages
 * @returns {ReadonlyArray<string>}
 */
export const checkCliGrammar = (usages) =>
  usages.flatMap((entry) => {
    const options = optionsOf(entry.usage);
    return [
      ...(entry.usage.includes("${")
        ? [
            finding(
              entry,
              "unreadable",
              "the usage holds an expression the lint cannot read; write it as a string, or a template of string constants",
            ),
          ]
        : []),
      ...spellingFindings(entry, options),
      ...options
        .filter((option) => !shortOption.test(option))
        .flatMap((option) => shapeFindings(entry, option)),
    ];
  });

const rowPattern = /^ {2,6}\[\s*(["`])((?:\\.|(?!\1)[^\\])*)\1,\s*[01],/gmu;
const constantPattern = /^const ([A-Z][A-Z0-9_]*) =\s*"((?:[^"\\]|\\.)*)";/gmu;
const interpolation = /\$\{([A-Z][A-Z0-9_]*)\}/gu;

/**
 * The usages of one command-tree fragment: the first string of each leaf row
 * `["<usage>", 0 | 1, ...]`, with a `${NAME}` of a string constant of the file
 * filled in. A usage that still holds an expression is a finding.
 * @param {string} path @param {string} source
 * @returns {ReadonlyArray<TreeUsage>}
 */
export const parseTreeUsages = (path, source) => {
  const constants = new Map(
    [...source.matchAll(constantPattern)].map((match) => [
      match[1] ?? "",
      match[2] ?? "",
    ]),
  );
  return [...source.matchAll(rowPattern)].map((match) => {
    const line = source
      .slice(0, match.index + match[0].indexOf(match[1] ?? ""))
      .split("\n").length;
    return {
      usage: (match[2] ?? "").replaceAll(
        interpolation,
        /** @type {(text: string, name: string) => string} */ (
          (text, name) => constants.get(name) ?? text
        ),
      ),
      where: `${path}:${String(line)}`,
    };
  });
};

/**
 * Every usage of the command tree, from its feature fragments.
 * @param {string} root
 * @returns {ReadonlyArray<TreeUsage>}
 */
export const readTreeUsages = (root) =>
  listTreeSourcePaths(root).flatMap((path) =>
    parseTreeUsages(path, readFileSync(join(root, path), "utf8")),
  );

if (isDirectRun(import.meta.url)) {
  const usages = readTreeUsages(repositoryRoot);
  if (process.argv[2] === "--usages") {
    usages.forEach(({ usage }) => {
      console.info(usage);
    });
  } else {
    const findings =
      usages.length === 0
        ? ["cli-grammar: no command tree usage found under apps/cli/src"]
        : checkCliGrammar(usages);
    findings.forEach((message) => {
      console.error(message);
    });
    if (findings.length > 0) process.exitCode = 1;
  }
}
