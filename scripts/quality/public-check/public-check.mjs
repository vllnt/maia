import console from "node:console";
import { resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { runRepositoryGit } from "../../lib/process.mjs";
import {
  manifestPath,
  manifestScopes,
  plantedFixture,
} from "../genericity/genericity.mjs";
import { lineMatcher, readTerms } from "../genericity/private-data-policy.mjs";

import {
  addressCheck,
  blobText,
  check,
  confirmationCheck,
  identityCheck,
  licenceCheck,
  short,
  termCheck,
  workList,
} from "./checks.mjs";
import { gitText, nameCommits, scanHistory } from "./history.mjs";
import { checkHosted, githubApi } from "./hosted.mjs";
import { secretCheck } from "./secrets.mjs";

/**
 * `pnpm public:check` (PUB-1): whether this repository may go public. Seven
 * checks over every ref and the hosted settings; exit 0 when all pass, exit
 * 1 with each finding naming its check, the object, ref or file, and the
 * fix. `--list` prints the in-place rewrite's work list instead: every
 * object a branch or tag reaches that holds a private term (D-457). It
 * reads and writes nothing.
 *
 * Private inputs never enter the repository and never print: the term list
 * (`MAIA_GEN_DENYLIST`, or the file `MAIA_GEN_DENYLIST_FILE` names, as the
 * genericity check reads it) and the owner's confirmations
 * (`--confirmations <file>`). A finding prints an address masked and a term
 * never.
 *
 * `--pre-flip` is for the run before the flip. On a repository the API
 * reports as private, it lists the settings GitHub offers to public
 * repositories alone as "after the flip", and they do not fail the run. A
 * public repository always gets the normal run (see hosted.mjs).
 */

/** @typedef {import("./checks.mjs").CheckResult} CheckResult */
/** @typedef {import("./checks.mjs").TreeEntry} TreeEntry */
/** @typedef {import("./checks.mjs").Terms} Terms */
/**
 * @typedef {Readonly<{
 *   api?: import("./hosted.mjs").ReadApi | undefined;
 *   confirmations?: string | undefined;
 *   environment: Readonly<NodeJS.ProcessEnv>;
 *   gitDirectory: string;
 *   preFlip?: boolean | undefined;
 *   repository?: string | undefined;
 *   scanner?: string | undefined;
 * }>} Options
 * @typedef {Readonly<{
 *   checks: ReadonlyArray<CheckResult>;
 *   ok: boolean;
 *   repository: string;
 *   scanned: Readonly<Record<string, number>>;
 *   workList: ReadonlyArray<import("./checks.mjs").WorkItem>;
 * }>} Report
 */

/** The files at HEAD. @param {string} gitDirectory @returns {ReadonlyArray<TreeEntry>} */
const headTree = (gitDirectory) =>
  gitText(gitDirectory, ["ls-tree", "-r", "-z", "--full-tree", "HEAD"])
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => {
      const tab = entry.indexOf("\t");
      const [mode = "", type = "", object = ""] = entry
        .slice(0, tab)
        .split(" ");
      return { mode, object, path: entry.slice(tab + 1), type };
    });

/** @param {Readonly<NodeJS.ProcessEnv>} environment */
const loadTerms = (environment) => {
  try {
    const terms = readTerms(environment);
    return {
      problem:
        terms.length === 0
          ? "no private term list: MAIA_GEN_DENYLIST_FILE names no file and MAIA_GEN_DENYLIST is empty"
          : "",
      terms,
    };
  } catch (error) {
    return {
      problem:
        error instanceof Error ? error.message : "the term list is unreadable",
      terms: [],
    };
  }
};

/**
 * The private terms as a finder of each term and its lines, and as a test
 * for one text; none when the list is missing.
 * @param {Readonly<NodeJS.ProcessEnv>} environment @param {ReadonlyArray<string>} scopes
 * @returns {Terms}
 */
const termTools = (environment, scopes) => {
  const { problem, terms } = loadTerms(environment);
  const matchers = terms.map((term) => ({
    match: lineMatcher([term], scopes),
    term,
  }));
  /** @type {import("./history.mjs").TermFinder} */
  const findTerms = (text) => {
    const lowered = text.toLowerCase();
    return matchers
      .filter(({ term }) => lowered.includes(term))
      .map(({ match, term }) => ({ lines: match(text), term }))
      .filter(({ lines }) => lines.length > 0);
  };
  return {
    findTerms,
    matchesTerm: (text) => findTerms(text).length > 0,
    problem,
  };
};

/** The repository as `owner/name`: the option, CI, or the origin remote. @param {Options} options */
const repositoryName = ({ environment, gitDirectory, repository }) => {
  if (repository !== undefined && repository !== "") return repository;
  const fromCi = environment.GITHUB_REPOSITORY ?? "";
  if (fromCi !== "") return fromCi;
  const remote = runRepositoryGit({
    arguments: ["remote", "get-url", "origin"],
    cwd: gitDirectory,
  }).stdout.trim();
  return /github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/u.exec(remote)?.[1] ?? "";
};

/**
 * Names for findings that never print a term: a path or ref that holds one
 * prints as a placeholder.
 * @param {string} gitDirectory @param {Terms} terms
 */
const namers = (gitDirectory, terms) => {
  /** @param {string} text @param {string} fallback */
  const safe = (text, fallback) =>
    terms.matchesTerm(text) || /\p{Cc}/u.test(text) ? fallback : text;
  return {
    /** @param {ReadonlyArray<string>} commits */
    namer: (commits) => {
      const names = nameCommits(gitDirectory, commits);
      return (/** @type {string} */ commit) => {
        const reference = safe(
          names.get(commit) ?? "",
          "a ref whose name holds a private term",
        );
        return `commit ${short(commit)}${reference === "" ? "" : ` (${reference})`}`;
      };
    },
    /** @param {string} path */
    safePath: (path) => safe(path, "a path that holds a private term"),
  };
};

/** @param {string} gitDirectory @param {ReadonlyArray<TreeEntry>} tree */
const mailmapAddresses = (gitDirectory, tree) => {
  const entry = tree.find(({ path }) => path === ".mailmap");
  const text = entry === undefined ? "" : blobText(gitDirectory, entry.object);
  return new Set(
    [...text.matchAll(/<([^>\n]+)>/gu)].map(([, address = ""]) =>
      address.toLowerCase(),
    ),
  );
};

/** @param {string} gitDirectory @param {ReadonlyArray<TreeEntry>} tree */
const workflowFiles = (gitDirectory, tree) =>
  tree
    .filter(({ path }) => /^\.github\/workflows\/[^/]+\.ya?ml$/u.test(path))
    .map(({ object, path }) => ({
      path,
      source: blobText(gitDirectory, object),
    }));

/** The npm scopes the manifests at HEAD mention. @param {string} gitDirectory @param {ReadonlyArray<TreeEntry>} tree */
const headScopes = (gitDirectory, tree) => [
  ...new Set(
    tree
      .filter(({ path }) => manifestPath.test(path))
      .flatMap(({ object }) => manifestScopes(blobText(gitDirectory, object))),
  ),
];

/**
 * The report of the checks, with what the history pass read.
 * @param {Readonly<{ history: import("./history.mjs").History; repository: string; safePath: (path: string) => string; terms: Terms }>} scan
 * @param {ReadonlyArray<CheckResult>} checks
 * @returns {Report}
 */
const buildReport = ({ history, repository, safePath, terms }, checks) => {
  const { blobs, commits, references, tags } = history;
  return {
    checks,
    ok: checks.every(({ ok }) => ok),
    repository,
    scanned: { blobs, commits, references, tags },
    workList: terms.problem === "" ? workList(history, terms, safePath) : [],
  };
};

/**
 * The hosted check, with what pre-flip mode defers.
 * @param {Options} options
 * @param {Readonly<{ matchesTerm: (text: string) => boolean; repository: string; tree: ReadonlyArray<TreeEntry> }>} scope
 * @returns {CheckResult}
 */
const hostedCheck = (
  { api, gitDirectory, preFlip },
  { matchesTerm, repository, tree },
) => {
  const hosted = checkHosted({
    api: api ?? githubApi("gh"),
    matchesTerm,
    preFlip,
    repository,
    workflows: workflowFiles(gitDirectory, tree),
  });
  return {
    ...check("hosted", hosted.findings, hosted.counts),
    afterFlip: hosted.afterFlip,
  };
};

/**
 * Runs every check.
 * @param {Options} options
 * @returns {Promise<Report>}
 */
export const runPublicCheck = async (options) => {
  const { confirmations, environment, gitDirectory, scanner } = options;
  const tree = headTree(gitDirectory);
  const terms = termTools(environment, headScopes(gitDirectory, tree));
  const history = await scanHistory({
    findTerms: terms.findTerms,
    gitDirectory,
    skipTermsAt: plantedFixture,
  });
  const { namer, safePath } = namers(gitDirectory, terms);
  const repository = repositoryName(options);
  return buildReport({ history, repository, safePath, terms }, [
    identityCheck(history, mailmapAddresses(gitDirectory, tree), namer),
    addressCheck(history, namer, safePath),
    secretCheck({ gitDirectory, safePath, scanner }),
    termCheck({ history, namer, safePath, terms, tree }),
    hostedCheck(options, { matchesTerm: terms.matchesTerm, repository, tree }),
    licenceCheck(gitDirectory, tree),
    confirmationCheck(confirmations, [repositoryRoot, gitDirectory]),
  ]);
};

/**
 * The rewrite's work list as lines: kind, full object id, lines and path,
 * separated by tabs, with `-` for an empty field.
 * @param {Report} report
 */
export const formatWorkList = ({ workList: items }) =>
  items.map(({ kind, lines, object, path }) =>
    [
      kind,
      object,
      lines.length === 0 ? "-" : lines.join(","),
      path === "" ? "-" : path,
    ].join("\t"),
  );

/** @param {Readonly<Record<string, number>>} counts */
const listCounts = (counts) =>
  Object.entries(counts)
    .map(([key, value]) => `${key} ${String(value)}`)
    .join(", ");

/**
 * The report as lines: one per check, one per finding, then the verdict.
 * @param {Report} report
 */
export const formatReport = ({ checks, ok, repository, scanned }) => {
  const failed = checks.filter((result) => !result.ok);
  const deferred = checks.flatMap(({ afterFlip }) => afterFlip).length;
  return [
    `PUB-1 ${repository}: ${listCounts(scanned)}`,
    ...checks.flatMap(({ afterFlip, counts, findings, id, ok: passed }) => [
      `PUB-1 ${id}: ${passed ? "pass" : "FAIL"} (${listCounts(counts)})`,
      ...findings.map(
        ({ fix, problem, where }) =>
          `  ${id}: ${where}: ${problem}. Fix: ${fix}`,
      ),
      ...afterFlip.map(
        ({ fix, problem, where }) =>
          `  ${id}: after the flip: ${where}: ${problem}. Then: ${fix}`,
      ),
    ]),
    ...(deferred > 0
      ? [
          `PUB-1 pre-flip: ${String(deferred)} public-only settings wait for the flip; turn them on right after it`,
        ]
      : []),
    ok
      ? "PUB-1 ok: every check passed; the repository may go public"
      : `PUB-1 failed: ${String(failed.length)} of ${String(checks.length)} checks (${failed.map(({ id }) => id).join(", ")}); the repository stays private`,
  ];
};

const main = async () => {
  const { values } = parseArgs({
    options: {
      confirmations: { type: "string" },
      ["git-dir"]: { type: "string" },
      json: { type: "boolean" },
      list: { type: "boolean" },
      ["pre-flip"]: { type: "boolean" },
      repository: { type: "string" },
    },
  });
  const report = await runPublicCheck({
    confirmations: values.confirmations,
    environment: process.env,
    gitDirectory: resolve(values["git-dir"] ?? repositoryRoot),
    preFlip: values["pre-flip"] === true,
    repository: values.repository,
  });
  const list = values.list === true;
  if (values.json === true) {
    const body = list ? { workList: report.workList } : report;
    console.info(JSON.stringify({ schemaVersion: 1, ...body }, undefined, 2));
  } else {
    (list ? formatWorkList(report) : formatReport(report)).forEach((line) => {
      (report.ok || list ? console.info : console.error)(line);
    });
  }
  process.exitCode = report.ok ? 0 : 1;
};

if (isDirectRun(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(
      `PUB-1 usage: ${error instanceof Error ? error.message : "bad arguments"}`,
    );
    process.exitCode = 2;
  }
}
