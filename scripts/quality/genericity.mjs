import console from "node:console";
import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { runRepositoryGit } from "../lib/process.mjs";

/**
 * Fails closed on deployment-specific identifiers (GEN). The terms come from
 * the `MAIA_GEN_DENYLIST` secret, one per line, and on a developer machine
 * also from the file `MAIA_GEN_DENYLIST_FILE` names. A term matches as a whole
 * word, ignoring case.
 * The scan covers every tracked file, and on request commit messages and pull
 * request text. Nothing prints, logs or writes a term: a finding names a file
 * and a line. Without a term the scan reports "unverified" and never passes.
 * Exit 0: scanned, no match. Exit 1: a match. Exit 2: unverified.
 */

/** The planted fixture holds the canary term; the whole-repository scan skips it. */
export const plantedFixture = "scripts/quality/genericity-fixtures/planted.txt";

/**
 * A reason the scan cannot verify. Its message never holds scanned text, so
 * it prints; any other error prints its name alone.
 */
class Unverified extends Error {}

/** @typedef {(text: string) => ReadonlyArray<number>} Matcher */
/** @typedef {"clean" | "failed" | "unverified"} Status */
/** @typedef {Readonly<{ lines: ReadonlyArray<string>; status: Status }>} Verdict */

/**
 * @typedef {Readonly<{
 *   commits?: string | undefined;
 *   event?: string | undefined;
 *   paths?: ReadonlyArray<string> | undefined;
 *   selfTest?: boolean | undefined;
 * }>} Scan
 */

/** @param {Status} status @param {...string} lines @returns {Verdict} */
const result = (status, ...lines) => ({ lines, status });

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const gitOutput = (root, arguments_) => {
  const run = runRepositoryGit({
    arguments: arguments_,
    cwd: root,
    maximumBufferBytes: 64 * 1024 * 1024,
  });
  if (run.status !== 0) {
    throw new Unverified(
      `git ${arguments_[0] ?? ""} failed: ${run.stderr.trim()}`,
    );
  }
  return run.stdout;
};

/**
 * The text of a regular, non-binary file; a missing file reads as none.
 * @param {string} file
 */
const readText = (file) => {
  try {
    if (!lstatSync(file).isFile()) return;
    const bytes = readFileSync(file);
    return bytes.includes(0) ? undefined : bytes.toString("utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
};

/**
 * The lowercase terms of the two sources: blank lines and `#` lines drop out.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 */
export const readTerms = (environment) => {
  const file = environment.MAIA_GEN_DENYLIST_FILE;
  const local = file === undefined || file === "" ? "" : readText(file);
  if (local === undefined) {
    throw new Unverified("MAIA_GEN_DENYLIST_FILE names no readable text file");
  }
  return [
    ...new Set(
      `${environment.MAIA_GEN_DENYLIST ?? ""}\n${local}`
        .split(/\r?\n/u)
        .map((line) => line.trim().toLowerCase())
        .filter((line) => line !== "" && !line.startsWith("#")),
    ),
  ];
};

/**
 * The npm scopes the tracked manifests mention (`"@scope/name"`): public
 * package scopes, so no deployment secret.
 * @param {string} root @param {ReadonlyArray<string>} tracked
 */
export const packageScopes = (root, tracked) => [
  ...new Set(
    tracked
      .filter((path) => /(?:^|\/)package\.json$/u.test(path))
      .flatMap((path) =>
        [
          ...(readText(resolve(root, path)) ?? "").matchAll(/"@([\w.~-]+)\//gu),
        ].map(([, scope = ""]) => scope.toLowerCase()),
      ),
  ),
];

/**
 * A pattern that finds a lowercase term as a whole word: a letter or digit
 * next to an edge of the term that is itself a letter or digit joins a longer
 * word, so `betazetaprime` holds no `zeta`.
 * @param {string} term
 */
const wholeWord = (term) =>
  new RegExp(
    `${/^[a-z0-9]/u.test(term) ? "(?<![a-z0-9])" : ""}${term.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`)}${/[a-z0-9]$/u.test(term) ? "(?![a-z0-9])" : ""}`,
    "u",
  );

/**
 * The 1-based lines of a text that hold a term as a whole word, after the
 * allowed scope spans (`@scope/`) turn blank.
 * @param {ReadonlyArray<string>} terms @param {ReadonlyArray<string>} scopes
 * @returns {Matcher}
 */
export const lineMatcher = (terms, scopes) => {
  const allowed = new RegExp(
    `@(?:${scopes.map((scope) => scope.replaceAll(".", String.raw`\.`)).join("|") || "(?!)"})/`,
    "gu",
  );
  const patterns = terms.map((term) => wholeWord(term));
  return (text) => {
    const lowered = text.toLowerCase();
    if (!terms.some((term) => lowered.includes(term))) return [];
    return lowered
      .replace(allowed, " ")
      .split(/\r?\n/u)
      .flatMap((line, index) =>
        patterns.some((pattern) => pattern.test(line)) ? [index + 1] : [],
      );
  };
};

/**
 * One finding per matching line, except the planted fixture's. A path that
 * holds a term never prints: the finding names the file's place in the list.
 * @param {string} root @param {ReadonlyArray<string>} paths @param {Matcher} matches
 */
const fileFindings = (root, paths, matches) =>
  paths.flatMap((path, index) => {
    if (path === plantedFixture) return [];
    const nameHit = matches(path).length > 0;
    const where = nameHit ? `file ${String(index + 1)} of the list` : path;
    return [
      ...(nameHit ? [`${where}: its name matches`] : []),
      ...matches(readText(resolve(root, path)) ?? "").map(
        (line) => `${where}:${String(line)}`,
      ),
    ];
  });

/** @param {string} root @param {string} range @param {Matcher} matches */
const commitFindings = (root, range, matches) =>
  gitOutput(root, ["log", "-z", "--format=%H%n%B", "--end-of-options", range])
    .split("\0")
    .flatMap((record) => {
      const [sha = "", ...message] = record.trim().split("\n");
      return matches(message.join("\n")).map(
        (line) => `commit ${sha}: line ${String(line)}`,
      );
    });

/** @param {string} path @param {Matcher} matches */
const pullRequestFindings = (path, matches) => {
  /** @type {{ pull_request?: Record<string, unknown> | null } | null} */
  let event;
  try {
    event = JSON.parse(readText(path) ?? "null");
  } catch {
    throw new Unverified("the event payload is not valid JSON");
  }
  const pullRequest = event?.pull_request;
  if (typeof pullRequest !== "object" || pullRequest === null) {
    throw new Unverified("the event payload has no pull_request");
  }
  return [
    ["pull request title", pullRequest.title],
    ["pull request body", pullRequest.body],
  ].flatMap(([label, text]) =>
    typeof text === "string"
      ? matches(text).map((line) => `${String(label)}: line ${String(line)}`)
      : [],
  );
};

/**
 * Whether the terms detect the planted fixture, which proves the secret holds
 * the canary term and the scan can fail.
 * @param {string} root @param {Matcher} matches
 */
const selfTest = (root, matches) => {
  const text = readText(resolve(root, plantedFixture));
  if (text === undefined)
    throw new Unverified("the planted fixture is missing");
  return matches(text).length > 0
    ? result("clean", "GEN self-test ok: the planted fixture matched")
    : result(
        "failed",
        "GEN self-test: the planted fixture was not detected; add the canary term to MAIA_GEN_DENYLIST",
      );
};

/**
 * @param {Scan} scan
 * @param {Readonly<{ matches: Matcher; root: string; tracked: ReadonlyArray<string> }>} context
 */
const scanTargets = (scan, { matches, root, tracked }) => {
  const files = scan.paths ?? tracked;
  const findings = [
    ...fileFindings(root, files, matches),
    ...(scan.commits === undefined
      ? []
      : commitFindings(root, scan.commits, matches)),
    ...(scan.event === undefined
      ? []
      : pullRequestFindings(resolve(root, scan.event), matches)),
  ];
  return findings.length > 0
    ? result(
        "failed",
        ...findings,
        `GEN failed: ${String(findings.length)} match(es); the terms stay out of the log`,
      )
    : result(
        "clean",
        `GEN ok: no match (${String(files.length)} file(s) scanned)`,
      );
};

/**
 * @param {Scan} scan
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; root: string }>} context
 * @returns {Verdict}
 */
export const runGenericity = (scan, { environment, root }) => {
  try {
    const terms = readTerms(environment);
    if (terms.length === 0) {
      return result(
        "unverified",
        "GEN unverified: MAIA_GEN_DENYLIST is empty or unset",
      );
    }
    const tracked = gitOutput(root, ["ls-files", "-z"])
      .split("\0")
      .filter((path) => path !== "");
    const matches = lineMatcher(terms, packageScopes(root, tracked));
    return scan.selfTest === true
      ? selfTest(root, matches)
      : scanTargets(scan, { matches, root, tracked });
  } catch (error) {
    const reason =
      error instanceof Unverified
        ? error.message
        : `unexpected ${error instanceof Error ? error.name : "failure"}`;
    return result("unverified", `GEN unverified: ${reason}`);
  }
};

if (isDirectRun(import.meta.url)) {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: {
        commits: { type: "string" },
        event: { type: "string" },
        paths: { type: "boolean" },
        ["self-test"]: { type: "boolean" },
        ["warn-unverified"]: { type: "boolean" },
      },
    });
    const { lines, status } = runGenericity(
      {
        commits: values.commits,
        event: values.event,
        paths: values.paths === true ? positionals : undefined,
        selfTest: values["self-test"],
      },
      { environment: process.env, root: repositoryRoot },
    );
    lines.forEach((line) => {
      (status === "clean" ? console.info : console.error)(line);
    });
    process.exitCode = {
      clean: 0,
      failed: 1,
      unverified: values["warn-unverified"] === true ? 0 : 2,
    }[status];
  } catch (error) {
    console.error(
      `GEN usage: ${error instanceof Error ? error.message : "bad arguments"}`,
    );
    process.exitCode = 2;
  }
}
