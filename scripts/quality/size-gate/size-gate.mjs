import console from "node:console";
import { posix } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import {
  descriptionTrailerValues,
  trailerValues,
} from "../../lib/commit-message.mjs";
import { acceptingDescription } from "../../lib/github-api.mjs";
import { runGit } from "../change-scope.mjs";

/**
 * Count tracked files directly in each source folder and code lines across
 * the repository. Compare moved paths with their originals. Existing
 * violations may stay or shrink. Growth requires a path and reason in the
 * change's trailers. New violations and unused reasons always fail.
 * See docs/contributing/development.mdx for the limits and command modes.
 */

/** @typedef {Readonly<{ folders: ReadonlyMap<string, number>; lines: ReadonlyMap<string, number> }>} TreeSizes */
/** @typedef {Readonly<{ grows: boolean; path: string; text: string }>} Regression */

export const folderLimit = 10;
export const lineLimit = 400;
export const acceptedTrailer = "Size-Accepted";
const folderRoot = /^(?:apps|packages|services|crates|scripts|extensions)\//u;
const codeGlobs = [
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "rs",
].map((extension) => `*.${extension}`);
const acceptanceLine = /^(\S+)\s+(\S.*)$/su;
const advice = `Split the folder or file by responsibility (docs/contributing/source-organization.mdx). A file or folder moved with git mv counts against its old path. Growth of an existing offender that cannot wait for a split takes a "${acceptedTrailer}: <path> <reason>" line in a commit or in the last paragraph of the pull request description.`;

/** @param {string} root @param {ReadonlyArray<string>} arguments_ @param {ReadonlyArray<number>} [accepted] */
const gitOutput = (root, arguments_, accepted = [0]) => {
  const result = runGit(root, arguments_);
  if (!accepted.includes(result.status ?? -1)) {
    throw new Error(`git ${arguments_.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
};

/** The direct file count of each folder of `paths`. @param {ReadonlyArray<string>} paths */
const countFolders = (paths) =>
  paths.reduce((counts, path) => {
    const folder = posix.dirname(path);
    return counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }, /** @type {Map<string, number>} */ (new Map()));

/**
 * The direct file count of every folder under the counted roots, and the
 * line count of every code file, at `revision`.
 * @param {string} root @param {string} revision @returns {TreeSizes}
 */
export const measureTree = (root, revision) => {
  const prefix = `${revision}:`;
  const folders = countFolders(
    gitOutput(root, ["ls-tree", "-r", "-z", "--name-only", revision])
      .split("\0")
      .filter((path) => folderRoot.test(path)),
  );
  // NUL-delimited names match the rename scan even when Git quotes paths.
  const counts = gitOutput(
    root,
    ["grep", "-z", "-c", "-F", "-e", "", revision, "--", ...codeGlobs],
    [0, 1],
  );
  const lines = new Map(
    [...counts.matchAll(/([^\0]+)\0(\d+)\n/gu)].map(([, path = "", count]) => [
      path.slice(prefix.length),
      Number(count),
    ]),
  );
  return { folders, lines };
};

/** @param {ReadonlyMap<string, number>} sizes @param {number} limit */
const over = (sizes, limit) =>
  [...sizes]
    .filter(([, size]) => size > limit)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b));

/** Every folder and code file over its limit, largest first. @param {TreeSizes} sizes */
export const violations = ({ folders, lines }) => ({
  files: over(lines, lineLimit),
  folders: over(folders, folderLimit),
});

/**
 * The old path of each path a change renamed, from the output of
 * `git diff --diff-filter=R --name-status -z`: a status, the old path and the
 * new path for each rename.
 * @param {string} output @returns {ReadonlyMap<string, string>}
 */
export const parseRenames = (output) => {
  const fields = output.split("\0");
  return new Map(
    Array.from({ length: Math.floor(fields.length / 3) }, (_, index) => [
      fields[index * 3 + 2] ?? "",
      fields[index * 3 + 1] ?? "",
    ]),
  );
};

/**
 * Match a new folder to a vanished source when that source supplied
 * most of its files and all renames into the folder came from there.
 * @param {Readonly<{ base: TreeSizes; head: TreeSizes }>} sizes
 * @param {ReadonlyMap<string, string>} renames @param {string} folder
 */
const folderSource = ({ base, head }, renames, folder) => {
  if (base.folders.has(folder)) return folder;
  const moved = [...renames]
    .filter(([path]) => posix.dirname(path) === folder)
    .map(([, old]) => posix.dirname(old));
  const [source] = new Set(moved);
  const isMove =
    source !== undefined &&
    moved.every((old) => old === source) &&
    moved.length * 2 > (head.folders.get(folder) ?? 0) &&
    !head.folders.has(source);
  return isMove ? source : folder;
};

const displayPath = (/** @type {string} */ path) =>
  /\p{Cc}/u.test(path) ? JSON.stringify(path) : path;

/**
 * The violation of `path` at `count`, given its size `before` the change:
 * new when within the limit before, worsening when it grows, none otherwise.
 * @param {string} path @param {Readonly<{ before: number; count: number }>} size
 * @param {Readonly<{ limit: number; unit: string }>} rule
 * @returns {ReadonlyArray<Regression>}
 */
const judge = (path, { before, count }, { limit, unit }) => {
  if (before <= limit) {
    const text = `${displayPath(path)} has ${String(count)} ${unit}, over the limit of ${String(limit)}.`;
    return [{ grows: false, path, text }];
  }
  const text = `${displayPath(path)} grows from ${String(before)} to ${String(count)} ${unit} while over the limit of ${String(limit)}.`;
  return count > before ? [{ grows: true, path, text }] : [];
};

/**
 * The new and worsening violations of `head` against `base`.
 * @param {TreeSizes} base @param {TreeSizes} head
 * @param {ReadonlyMap<string, string>} renames
 * @returns {ReadonlyArray<Regression>}
 */
export const regressions = (base, head, renames) => {
  const { files, folders } = violations(head);
  // The largest eligible destination of a split inherits the old count.
  const unmatched = new Map(base.folders);
  return [
    ...folders.flatMap(([folder, count]) => {
      const source = folderSource({ base, head }, renames, folder);
      const before = unmatched.get(source) ?? 0;
      unmatched.delete(source);
      return judge(
        folder,
        { before, count },
        { limit: folderLimit, unit: "files" },
      );
    }),
    ...files.flatMap(([path, count]) =>
      judge(
        path,
        { before: base.lines.get(renames.get(path) ?? path) ?? 0, count },
        { limit: lineLimit, unit: "lines" },
      ),
    ),
  ];
};

/**
 * Why an acceptance line accepts nothing: a missing reason, or a path that
 * does not grow while over its limit. Undefined for a usable line.
 * @param {ReadonlyArray<Regression>} found @param {string} line
 */
const unusableReason = (found, line) => {
  const path = acceptanceLine.exec(line.trim())?.[1];
  if (path === undefined) {
    return `"${acceptedTrailer}: ${line}" needs a path and a reason.`;
  }
  return found.some((item) => item.grows && item.path === path)
    ? undefined
    : `"${acceptedTrailer}: ${line}" names ${path}, which does not grow while over its limit in this change; it accepts only the growth of an existing offender.`;
};

/**
 * The regressions the acceptance lines leave standing, the ones they accept,
 * and the lines that accept nothing.
 * @param {ReadonlyArray<Regression>} found @param {ReadonlyArray<string>} lines
 */
export const applyAcceptances = (found, lines) => {
  const reasons = new Map(
    lines
      .filter((line) => unusableReason(found, line) === undefined)
      .map((line) => acceptanceLine.exec(line.trim()) ?? [])
      .map(([, path = "", reason = ""]) => [path, reason]),
  );
  /** @param {Regression} item */
  const isAccepted = (item) => item.grows && reasons.has(item.path);
  return {
    accepted: found
      .filter((item) => isAccepted(item))
      .map(
        (item) => `${item.text} Accepted: ${String(reasons.get(item.path))}`,
      ),
    standing: found.filter((item) => !isAccepted(item)).map(({ text }) => text),
    unusable: lines.flatMap((line) => unusableReason(found, line) ?? []),
  };
};

/**
 * The acceptance lines of a change: its commit trailers and the trailers of
 * its description's last paragraph.
 * @param {string} root @param {string} range @param {string} description
 */
const acceptanceLines = (root, range, description) => [
  ...new Set([
    ...trailerValues(
      gitOutput(root, ["log", "-z", "--format=%B", range]),
      acceptedTrailer,
    ),
    ...descriptionTrailerValues(description, acceptedTrailer),
  ]),
];

/**
 * @param {string} since
 * @param {Readonly<{ files: ReadonlyArray<unknown>; folders: ReadonlyArray<unknown> }>} remaining
 * @param {Readonly<Record<"accepted" | "standing" | "unusable", ReadonlyArray<string>>>} result
 */
const report = (since, remaining, { accepted, standing, unusable }) => {
  const problems = [...standing, ...unusable];
  const acceptedText = accepted.map((line) => `- ${line}`);
  const folders = String(remaining.folders.length);
  const files = String(remaining.files.length);
  if (problems.length === 0) {
    return {
      fails: false,
      text: [
        `Size gate: no new or unaccepted worsening violation since ${since}. ${folders} folders over ${String(folderLimit)} files and ${files} files over ${String(lineLimit)} lines remain.`,
        ...acceptedText,
      ].join("\n"),
    };
  }
  return {
    fails: true,
    text: [
      `Size gate: ${String(problems.length)} problem(s) since ${since}:`,
      ...problems.map((line) => `- ${line}`),
      ...acceptedText,
      advice,
    ].join("\n"),
  };
};

/**
 * @param {string} root @param {Readonly<{ from: string; head: string }>} range
 * @param {ReadonlyArray<string>} lines
 */
const checkRange = (root, { from, head }, lines) => {
  const renames = parseRenames(
    gitOutput(root, [
      "diff",
      "--find-renames",
      "--diff-filter=R",
      "--name-status",
      "-z",
      from,
      head,
    ]),
  );
  const after = measureTree(root, head);
  const result = applyAcceptances(
    regressions(measureTree(root, from), after, renames),
    lines,
  );
  return report(from.slice(0, 9), violations(after), result);
};

/**
 * A branch shares one budget. Each squash commit landed on main has its own.
 * @param {string} root
 * @param {Readonly<{ base: string; description?: string; eachCommit?: boolean; head: string }>} change
 */
export const checkChange = (root, change) => {
  const { base, description = "", eachCommit, head } = change;
  const from = gitOutput(root, ["merge-base", base, head]).trim();
  const range = `${from}..${head}`;
  if (eachCommit !== true) {
    const lines = acceptanceLines(root, range, description);
    return checkRange(root, { from, head }, lines);
  }
  const commits = ["rev-list", "--first-parent", "--reverse", range];
  const results = gitOutput(root, commits)
    .split("\n")
    .filter((commit) => commit !== "")
    .map((commit) => {
      const parent = gitOutput(root, ["rev-parse", `${commit}^1`]).trim();
      const lines = acceptanceLines(root, `${commit}^!`, "");
      const result = checkRange(root, { from: parent, head: commit }, lines);
      return {
        fails: result.fails,
        text: `${commit.slice(0, 9)}: ${result.text}`,
      };
    });
  if (results.length === 0) {
    return { fails: false, text: "No commits since the base." };
  }
  return {
    fails: results.some(({ fails }) => fails),
    text: results.map(({ text }) => text).join("\n"),
  };
};

/** @param {string} root @param {string} revision */
export const checkStrict = (root, revision) => {
  const { files, folders } = violations(measureTree(root, revision));
  return {
    fails: files.length + folders.length > 0,
    text: [
      `Size gate (strict) at ${revision}: ${String(folders.length)} folders over ${String(folderLimit)} files, ${String(files.length)} files over ${String(lineLimit)} lines.`,
      ...folders.map(
        ([folder, count]) =>
          `folder ${displayPath(folder)}: ${String(count)} files`,
      ),
      ...files.map(
        ([path, count]) => `file ${displayPath(path)}: ${String(count)} lines`,
      ),
    ].join("\n"),
  };
};

const usage =
  "Usage: pnpm check:size [--base <ref>] [--head <ref>] [--each-commit] | --strict [--rev <ref>]";
const argumentOptions = /** @type {const} */ ({
  base: { type: "string" },
  "each-commit": { type: "boolean" },
  head: { type: "string" },
  rev: { type: "string" },
  strict: { type: "boolean" },
});

/** @param {ReadonlyArray<string>} arguments_ */
const parsedValues = (arguments_) => {
  try {
    return parseArgs({ args: [...arguments_], options: argumentOptions })
      .values;
  } catch {
    throw new Error(usage);
  }
};

/** @param {ReadonlyArray<string>} arguments_ */
export const parseArguments = (arguments_) => {
  const options = parsedValues(arguments_);
  const { base, head, rev, strict = false } = options;
  const eachCommit = options["each-commit"];
  const incompatible = strict ? (base ?? head ?? eachCommit) : rev;
  if (incompatible !== undefined) throw new Error(usage);
  return {
    base: base ?? "origin/main",
    eachCommit: eachCommit ?? false,
    head: head ?? "HEAD",
    revision: rev ?? "HEAD",
    strict,
  };
};

if (isDirectRun(import.meta.url)) {
  try {
    const options = parseArguments(process.argv.slice(2));
    const { fails, text } = options.strict
      ? checkStrict(repositoryRoot, options.revision)
      : checkChange(repositoryRoot, {
          ...options,
          description: options.eachCommit
            ? ""
            : await acceptingDescription(process.env),
        });
    (fails ? console.error : console.info)(text);
    process.exitCode = fails ? 1 : 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
