import { readFileSync } from "node:fs";
import { join } from "node:path";

import { repositoryRoot } from "../dev/environment.mjs";

/**
 * The repository's supply-chain policy that a release's install project
 * keeps: its overrides (the advisory fixes among them), its allowBuilds
 * refusals and its release-age exemptions. A checkout without development
 * dependencies writes the project, so this reads pnpm-workspace.yaml with
 * Node alone: the blocks it needs and no others, in the plain form the repository
 * writes them, and it refuses anything else rather than guess.
 *
 * @typedef {Readonly<{ allowBuilds: Readonly<Record<string, false>>; minimumReleaseAgeExclude: ReadonlyArray<string>; overrides: Readonly<Record<string, string>> }>} ShippedPolicy
 */

/** Maia's own packages: the release's tarballs, fresh by definition. */
const MAIA_PACKAGES = "@maiaos/*";

/**
 * Release-age exemptions for development tools that no release package
 * depends on; the shipped install leaves them out.
 */
const DEVELOPMENT_ONLY_EXEMPTIONS = new Set([
  "@scriptc/*",
  "@vllnt/*",
  "scriptc",
]);

/** The top-level blocks this reads; another YAML form in them throws. */
const BLOCKS = [
  "allowBuilds",
  "minimumReleaseAgeExclude",
  "overrides",
  "patchedDependencies",
];

/** @param {string} where @param {string} why */
const refuse = (where, why) =>
  new Error(`pnpm-workspace.yaml ${where}: ${why}`);

/**
 * Plain scalars a YAML 1.2 parser reads as null, a boolean or a number, not
 * as a string. A version such as 8.0.2 matches none of them.
 */
const NOT_A_STRING = [
  /^(?:~|null|Null|NULL)$/u,
  /^(?:true|True|TRUE|false|False|FALSE)$/u,
  /^[-+]?(?:\.\d+|\d+(?:\.\d*)?)(?:[eE][-+]?\d+)?$/u,
  /^(?:0o[0-7]+|0x[\da-fA-F]+)$/u,
  /^(?:[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/u,
];

/**
 * A double-quoted YAML scalar, which reads as JSON in the forms it takes here.
 * @param {string} text @param {string} where
 * @returns {unknown}
 */
const parseQuoted = (text, where) => {
  try {
    return /** @type {unknown} */ (JSON.parse(text));
  } catch {
    throw refuse(where, `cannot read ${text}`);
  }
};

/**
 * One plain, double-quoted or single-quoted YAML scalar, as a string.
 * @param {string} text @param {string} where
 */
const scalar = (text, where) => {
  if (text === "" || /^[!&*>?@`{|[\]%~]/u.test(text)) {
    throw refuse(where, `"${text}" is not a plain or quoted scalar`);
  }
  if (text.startsWith('"')) {
    const value = parseQuoted(text, where);
    if (typeof value !== "string") throw refuse(where, `cannot read ${text}`);
    return value;
  }
  if (text.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/u.test(text))
      throw refuse(where, `cannot read ${text}`);
    return text.slice(1, -1).replaceAll("''", "'");
  }
  if (/\s#|: |^-\s/u.test(text)) {
    throw refuse(where, `"${text}" holds a comment or a nested value`);
  }
  if (/\s$/u.test(text)) {
    throw refuse(where, `"${text}" ends in whitespace`);
  }
  if (NOT_A_STRING.some((literal) => literal.test(text))) {
    throw refuse(where, `"${text}" is not a string to a YAML parser; quote it`);
  }
  return text;
};

/**
 * The entries of one top-level block: two-space indented, one per line,
 * comments and blank lines skipped.
 * @param {ReadonlyArray<string>} lines @param {number} start
 */
const blockLines = (lines, start) => {
  const end = lines.findIndex(
    (line, index) => index > start && /^[^\s#]/u.test(line),
  );
  return lines
    .slice(start + 1, end === -1 ? lines.length : end)
    .filter((line) => !/^\s*(?:#.*)?$/u.test(line))
    .map((line) => {
      if (!/^ {2}\S/u.test(line)) {
        throw refuse(lines[start] ?? "", `"${line}" is nested or misaligned`);
      }
      return line.slice(2);
    });
};

/** @param {string} name @param {ReadonlyArray<string>} entries */
const mapping = (name, entries) => {
  /** @type {Set<string>} */
  const keys = new Set();
  return Object.fromEntries(
    entries.map((entry) => {
      const match =
        /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'#][^:]*?): (.*)$/u.exec(
          entry,
        );
      if (match === null) throw refuse(name, `"${entry}" is not key: value`);
      const key = scalar(match[1] ?? "", name);
      if (keys.has(key)) throw refuse(name, `${key} appears twice`);
      keys.add(key);
      const text = match[2] ?? "";
      return [
        key,
        /^(?:true|false)$/u.test(text) ? text === "true" : scalar(text, name),
      ];
    }),
  );
};

/** @param {string} name @param {ReadonlyArray<string>} entries */
const sequence = (name, entries) =>
  entries.map((entry) => {
    if (!entry.startsWith("- ")) throw refuse(name, `"${entry}" is not - item`);
    return scalar(entry.slice(2), name);
  });

/**
 * Reads the blocks the shipped policy needs from pnpm-workspace.yaml text.
 * A block absent from the file is absent from the result.
 * @param {string} text
 * @returns {Record<string, unknown>}
 */
export const readPolicyBlocks = (text) => {
  const lines = text.split("\n");
  return Object.fromEntries(
    BLOCKS.flatMap((name) => {
      const starts = lines.flatMap((line, index) =>
        line.startsWith(`${name}:`) ? [index] : [],
      );
      if (starts.length === 0) return [];
      const [start = 0] = starts;
      if (starts.length > 1 || lines[start] !== `${name}:`) {
        throw refuse(name, "must be one block of indented entries");
      }
      const entries = blockLines(lines, start);
      return [
        [
          name,
          name === "minimumReleaseAgeExclude"
            ? sequence(name, entries)
            : mapping(name, entries),
        ],
      ];
    }),
  );
};

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isPlainObject = (value) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = /** @type {unknown} */ (Object.getPrototypeOf(value));
  return prototype === Object.prototype || prototype === null;
};

/** pnpm's parent-to-child delimiter in an override key, at its second character. */
const STEP = /[^ |@]>/u;

/**
 * The package an override key replaces, read as pnpm reads it: the step
 * after the first `>` that follows neither `@`, a space nor `|`, so a `>` in
 * a range (`tar@>=7.0.0 <8.0.2`) stays in it; then the name without its
 * range. It refuses a key with a second parent rather than guess.
 * @param {string} key
 */
const overrideTarget = (key) => {
  const delimiter = key.search(STEP);
  const step = delimiter === -1 ? key : key.slice(delimiter + 2);
  if (STEP.test(step)) {
    throw refuse("overrides", `${key} names more than one parent`);
  }
  const at = step.indexOf("@", step.startsWith("@") ? 1 : 0);
  return at === -1 ? step : step.slice(0, at);
};

/** @param {unknown} overrides @returns {Readonly<Record<string, string>>} */
const shippedOverrides = (overrides) => {
  if (!isPlainObject(overrides) || Object.keys(overrides).length === 0) {
    throw refuse("overrides", "must be a non-empty mapping");
  }
  return Object.fromEntries(
    Object.entries(overrides).map(([key, value]) => {
      if (key === "" || typeof value !== "string" || value === "") {
        throw refuse("overrides", `${key} must map a name to a version`);
      }
      if (overrideTarget(key).startsWith("@maiaos/")) {
        throw refuse("overrides", `${key} would replace a release package`);
      }
      return [key, value];
    }),
  );
};

/** @param {unknown} allowBuilds @returns {Readonly<Record<string, false>>} */
const shippedBuildRefusals = (allowBuilds = {}) => {
  if (!isPlainObject(allowBuilds)) {
    throw refuse("allowBuilds", "must be a mapping");
  }
  Object.entries(allowBuilds).forEach(([key, value]) => {
    if (typeof value !== "boolean") {
      throw refuse("allowBuilds", `${key} must be true or false`);
    }
  });
  // A shipped install never allows a build script, whatever the repository does.
  return Object.fromEntries(
    Object.entries(allowBuilds).flatMap(([key, value]) =>
      value === false ? [[key, false]] : [],
    ),
  );
};

/** @param {unknown} exclude @returns {ReadonlyArray<string>} */
const shippedExemptions = (exclude = []) => {
  if (
    !Array.isArray(exclude) ||
    exclude.some((pattern) => typeof pattern !== "string" || pattern === "")
  ) {
    throw refuse("minimumReleaseAgeExclude", "must list package patterns");
  }
  return [
    ...new Set([
      .../** @type {ReadonlyArray<string>} */ (exclude).filter(
        (pattern) => !DEVELOPMENT_ONLY_EXEMPTIONS.has(pattern),
      ),
      MAIA_PACKAGES,
    ]),
  ];
};

/**
 * The policy a release's install project ships, checked: a non-empty set of
 * overrides, none of which replaces a release package; the allowBuilds
 * refusals and none of its allowances; and the release-age exemptions of runtime packages with Maia's
 * own. It leaves out minimumReleaseAge, the owner's call, and refuses
 * patchedDependencies, which an install project cannot carry.
 * @param {Readonly<Record<string, unknown>>} workspace pnpm-workspace.yaml's blocks
 * @returns {ShippedPolicy}
 */
export const shippedPolicy = (workspace) => {
  const patched = workspace.patchedDependencies;
  if (
    patched !== undefined &&
    (!isPlainObject(patched) || Object.keys(patched).length > 0)
  ) {
    throw refuse("patchedDependencies", "cannot ship in an install project");
  }
  return {
    allowBuilds: shippedBuildRefusals(workspace.allowBuilds),
    minimumReleaseAgeExclude: shippedExemptions(
      workspace.minimumReleaseAgeExclude,
    ),
    overrides: shippedOverrides(workspace.overrides),
  };
};

/** The repository's own shipped policy. */
export const repositoryPolicy = () =>
  shippedPolicy(
    readPolicyBlocks(
      readFileSync(join(repositoryRoot, "pnpm-workspace.yaml"), "utf8"),
    ),
  );

/** @param {string} text */
const quoted = (text) => JSON.stringify(text);

/**
 * A top-level YAML block, or nothing when it has no entries.
 * @param {string} name @param {ReadonlyArray<string>} entries
 */
const block = (name, entries) =>
  entries.length === 0 ? [] : [`${name}:`, ...entries];

/**
 * The install project's pnpm-workspace.yaml: the policy, with the release
 * pins over any override of the same key, every key and string quoted.
 * @param {ShippedPolicy} policy @param {Readonly<Record<string, string>>} pins
 */
export const installWorkspace = (policy, pins) => {
  return `${[
    ...block(
      "allowBuilds",
      Object.keys(policy.allowBuilds).map((key) => `  ${quoted(key)}: false`),
    ),
    ...block(
      "minimumReleaseAgeExclude",
      policy.minimumReleaseAgeExclude.map(
        (pattern) => `  - ${quoted(pattern)}`,
      ),
    ),
    ...block(
      "overrides",
      Object.entries({ ...policy.overrides, ...pins }).map(
        ([key, spec]) => `  ${quoted(key)}: ${quoted(spec)}`,
      ),
    ),
    "packageImportMethod: clone-or-copy",
  ].join("\n")}\n`;
};
