import console from "node:console";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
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
 * The scan covers every tracked file, and on request the commits of a range
 * or a list (`--commits`: each message and the files each commit adds or
 * changes), pull request text, other labelled text (a tag message, a draft)
 * and the files a range changes (`--changes`), all read
 * from Git without a checkout. Nothing prints, logs or writes a term: a finding names a file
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
 * A scan's targets. `commits` is a range, or a list of full commit ids; each
 * of `texts` prints as its label and a line.
 * @typedef {Readonly<{
 *   changes?: string | undefined;
 *   commits?: string | ReadonlyArray<string> | undefined;
 *   event?: string | undefined;
 *   paths?: ReadonlyArray<string> | undefined;
 *   selfTest?: boolean | undefined;
 *   texts?: ReadonlyArray<Readonly<{ label: string; text: string }>> | undefined;
 * }>} Scan
 */

/** @param {Status} status @param {...string} lines @returns {Verdict} */
const result = (status, ...lines) => ({ lines, status });

/**
 * A home folder path, which names an account; a template (`/home/<user>/`),
 * the CI runner's and a URL's `/home/` are none. Messages and drafts use it.
 */
export const homePathPattern =
  /(?<![\w.~-])(?:\/Users\/|\/home\/)(?![<${%]|runner\b)[^/\r\n]+|[A-Za-z]:\\Users\\(?![<${%])[^\\\r\n]+/iu;

const maximumCodePoint = 1_114_111;

/**
 * A line as read: `%2F`, `\x2F` and `\u002F` decoded, format characters
 * dropped, fullwidth forms folded. @param {string} line
 */
const readable = (line) =>
  line
    .replaceAll(/(?:%|\\x)([\da-f]{2})/giu, (_, hex) =>
      String.fromCodePoint(Number.parseInt(String(hex), 16)),
    )
    .replaceAll(/\\u\{?([\da-f]{4,6})\}?/giu, (escape, hex) => {
      const code = Number.parseInt(String(hex), 16);
      return code > maximumCodePoint ? escape : String.fromCodePoint(code);
    })
    .replaceAll(/\p{Cf}/gu, "")
    .normalize("NFKC");

/**
 * The 1-based lines of a text that hold a home path, as written or decoded.
 * @param {string} text
 */
export const homePathLines = (text) =>
  text
    .split("\n")
    .flatMap((line, index) =>
      homePathPattern.test(line) || homePathPattern.test(readable(line))
        ? [index + 1]
        : [],
    );

/**
 * @param {string} root @param {ReadonlyArray<string>} arguments_
 * @param {string} [input]
 */
const gitOutput = (root, arguments_, input) => {
  const run = runRepositoryGit({
    arguments: arguments_,
    cwd: root,
    ...(input === undefined ? {} : { input }),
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
 * What the scan reads of a tracked path: a link's target, or a file's bytes,
 * a binary file's included, decoded as UTF-8, which keeps every ASCII byte;
 * a missing path or a folder reads as none.
 * @param {string} path
 */
const readScanned = (path) => {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return readlinkSync(path);
    return stat.isFile() ? readFileSync(path, "utf8") : "";
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return "";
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

/** A path that names a package manifest. */
export const manifestPath = /(?:^|\/)package\.json$/u;

/**
 * The npm scopes a manifest's text mentions (`"@scope/name"`): public
 * package scopes, so no deployment secret.
 * @param {string} text
 */
export const manifestScopes = (text) =>
  [...text.matchAll(/"@([\w.~-]+)\//gu)].map(([, scope = ""]) =>
    scope.toLowerCase(),
  );

/**
 * The npm scopes the tracked manifests mention.
 * @param {string} root @param {ReadonlyArray<string>} tracked
 */
export const packageScopes = (root, tracked) => [
  ...new Set(
    tracked
      .filter((path) => manifestPath.test(path))
      .flatMap((path) => manifestScopes(readText(resolve(root, path)) ?? "")),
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
 * One finding per matching line of a file, except the planted fixture's. A
 * path that holds a term never prints, and neither does one that holds a
 * control character, which could start a log line of its own: the finding
 * names `place` instead.
 * @param {Readonly<{ path: string; place: string; text: string }>} file @param {Matcher} matches
 */
const pathFindings = ({ path, place, text }, matches) => {
  if (path === plantedFixture) return [];
  const nameHit = matches(path).length > 0;
  const where = nameHit || /\p{Cc}/u.test(path) ? place : path;
  return [
    ...(nameHit ? [`${where}: its name matches`] : []),
    ...matches(text).map((line) => `${where}:${String(line)}`),
  ];
};

/** @param {string} root @param {ReadonlyArray<string>} paths @param {Matcher} matches */
const fileFindings = (root, paths, matches) =>
  paths.flatMap((path, index) =>
    pathFindings(
      {
        path,
        place: `file ${String(index + 1)} of the list`,
        text: readScanned(resolve(root, path)),
      },
      matches,
    ),
  );

/**
 * The files a diff adds or changes, read as Git objects: the checkout holds
 * no file of it, so none of its code can run. A link's blob is its target
 * and a binary file's its bytes, so both count, as a tracked one does; a
 * submodule counts by name alone.
 * `diff` holds the `git` arguments that print it; `label` is how a finding
 * names a file whose path cannot print.
 * @param {string} root
 * @param {Readonly<{ diff: ReadonlyArray<string>; label: string }>} source
 * @param {Matcher} matches
 */
const diffFindings = (root, { diff, label }, matches) => {
  // Each change is two modes, the old and the new blob id and a status, then its path.
  const fields = gitOutput(root, [
    ...diff.slice(0, 1),
    "--raw",
    "-z",
    "--no-abbrev",
    "--no-renames",
    "--diff-filter=d",
    ...diff.slice(1),
  ]).split("\0");
  return fields.flatMap((change, index) => {
    const [, mode = "", , blob = ""] = change.split(" ");
    if (index % 2 === 1 || change === "") return [];
    const text =
      mode.startsWith("100") || mode === "120000"
        ? gitOutput(root, ["cat-file", "blob", blob])
        : "";
    return pathFindings(
      {
        path: fields[index + 1] ?? "",
        place: `${label} ${String(index / 2 + 1)}`,
        text,
      },
      matches,
    );
  });
};

/**
 * The files a `base...head` range adds or changes. Each side is a full commit
 * id: Git reads an empty side as the checkout, which would scan nothing and
 * pass.
 * @param {string} root @param {string} range @param {Matcher} matches
 */
const changeFindings = (root, range, matches) => {
  if (!/^[0-9a-f]{40,64}\.{3}[0-9a-f]{40,64}$/u.test(range)) {
    throw new Unverified("--changes takes two full commit ids");
  }
  return diffFindings(
    root,
    { diff: ["diff", "--end-of-options", range], label: "changed file" },
    matches,
  );
};

/**
 * The files one commit adds or changes against its first parent. A pull
 * request's commits stay readable on the host after a squash merge, so a
 * term a later commit removes still counts.
 * @param {string} root @param {string} sha @param {Matcher} matches
 */
const commitFileFindings = (root, sha, matches) =>
  diffFindings(
    root,
    {
      diff: [
        "diff-tree",
        "-r",
        "--no-commit-id",
        "--root",
        "-m",
        "--first-parent",
        sha,
      ],
      label: `commit ${sha} file`,
    },
    matches,
  ).map((finding) =>
    finding.startsWith(`commit ${sha}`) ? finding : `commit ${sha}: ${finding}`,
  );

/**
 * Each commit's id and message, of a range or a list (none for an empty one).
 * @param {string} root @param {string | ReadonlyArray<string>} commits
 */
const commitLog = (root, commits) => {
  const log = ["log", "-z", "--format=%H%n%B"];
  if (typeof commits === "string") {
    return gitOutput(root, [...log, "--end-of-options", commits]);
  }
  return commits.length === 0
    ? ""
    : gitOutput(
        root,
        [...log, "--no-walk=unsorted", "--stdin"],
        `${commits.join("\n")}\n`,
      );
};

/** @param {string} root @param {string | ReadonlyArray<string>} commits @param {Matcher} matches */
const commitFindings = (root, commits, matches) =>
  commitLog(root, commits)
    .split("\0")
    .flatMap((record) => {
      const [sha = "", ...message] = record.trim().split("\n");
      if (sha === "") return [];
      return [
        ...matches(message.join("\n")).map(
          (line) => `commit ${sha}: line ${String(line)}`,
        ),
        ...commitFileFindings(root, sha, matches),
      ];
    });

/**
 * @param {ReadonlyArray<Readonly<{ label: string; text: unknown }>>} texts
 * @param {Matcher} matches
 */
const textFindings = (texts, matches) =>
  texts.flatMap(({ label, text }) =>
    typeof text === "string"
      ? matches(text).map((line) => `${label}: line ${String(line)}`)
      : [],
  );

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
  return textFindings(
    [
      { label: "pull request title", text: pullRequest.title },
      { label: "pull request body", text: pullRequest.body },
    ],
    matches,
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
    ...(scan.changes === undefined
      ? []
      : changeFindings(root, scan.changes, matches)),
    ...(scan.commits === undefined
      ? []
      : commitFindings(root, scan.commits, matches)),
    ...(scan.event === undefined
      ? []
      : pullRequestFindings(resolve(root, scan.event), matches)),
    ...textFindings(scan.texts ?? [], matches),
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
        changes: { type: "string" },
        commits: { type: "string" },
        event: { type: "string" },
        paths: { type: "boolean" },
        ["self-test"]: { type: "boolean" },
        ["warn-unverified"]: { type: "boolean" },
      },
    });
    const { lines, status } = runGenericity(
      {
        changes: values.changes,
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
