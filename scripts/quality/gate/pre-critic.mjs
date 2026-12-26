import console from "node:console";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { CANARY_PLAN } from "../../benchmarks/canary-verify.mjs";
import { KPIS } from "../../benchmarks/measure.mjs";
import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { descriptionTrailerValues } from "../../lib/github/commit-message.mjs";
import { runCommand, runRepositoryGit } from "../../lib/process.mjs";
import { metricsDirectory } from "../../metrics/history/history.mjs";
import {
  acceptanceTrailer,
  parseAcceptances,
} from "../../metrics/verdict/acceptance.mjs";
import { checkSubject, titleVariable } from "../change-guard.mjs";
import {
  describeScope,
  localChangedPaths,
  resolveChangeScope,
  runGit,
} from "../change-scope.mjs";
import {
  acceptanceKeys,
  commitLog,
  missingTrailers,
} from "../ci-guards/description-trailers.mjs";
import { changeGrowth, failLines } from "../growth.mjs";
import { draftProblems } from "../public-check/outgoing.mjs";

import { defaultBase } from "./check-changed.mjs";
import { coveringStamp } from "./gate-stamp.mjs";

/**
 * The hygiene a critic would send back, checked before a builder asks for a
 * review and reported all at once: `node scripts/quality/gate/pre-critic.mjs
 * <description-file> [--base <ref>] [--title <title>]`, with the pull
 * request description the merge queue squashes with. It checks that
 * - the title passes as the subject that lands on main, and the title and
 *   description pass the public-data rules (`pnpm public:check-text`);
 * - the description names its row (`Row <id>`, or a `No row: <reason>` line) and its proof,
 *   a test file or a story;
 * - keeps every acceptance trailer in its last paragraph, which must read
 *   the same to `git interpret-trailers --parse`;
 * - holds every acceptance the squash needs: each one its commits carry
 *   (description-trailers.mjs), `Growth-Accepted` past the growth budget
 *   (growth.mjs), and a `Metrics-Accepted` line for each metric that fails
 *   in the comparison of HEAD that `pnpm check:changed` stored when the
 *   change reaches a package.
 * It runs the generated-file checks, requires a full `pnpm check:changed`
 * pass on HEAD's tree (its stamp, gate-stamp.mjs), which tested every
 * package the change affects, or without one every check `main` requires
 * green on HEAD's exact commit in CI (`gh api --paginate`), and notes how
 * canary verification proves each story the change touches. It builds and
 * measures nothing. With `--text`, it runs the checks CI runs on the
 * title and description and no other, before a push, `gh pr
 * create` or `gh pr edit`: it reads Git and local files, and no CI.
 */

/** @typedef {Readonly<{ key: string; verdict: string }>} Row */

const rowPattern =
  /\bRow `?(?:[a-z][\da-z-]*\.[\da-z.-]*[\da-z]|[A-Z][\dA-Z]*-[\dA-Z.-]*[\dA-Z])\b|^No row: \S/mu;
const proofPatterns = [
  /[\w./-]+\.(?:spec|test)\.[cm]?[jt]sx?\b/u,
  /`[\w.-]+` stor(?:y|ies)\b/u,
  /\bstor(?:y|ies) `?(?:[\w.-]+`|[A-Z][\dA-Z]*-[\dA-Z-]+)/u,
];

/** @param {string} value */
const collapse = (value) => value.trim().replaceAll(/\s+/gu, " ");

/**
 * How often a key starts a line of the description.
 * @param {string} text @param {string} key
 */
const keyLines = (text, key) =>
  [...text.matchAll(new RegExp(`^${key}[\\t ]*:`, "gimu"))].length;

/**
 * Every value of a key in `git interpret-trailers --parse` output, which
 * prints each trailer it reads on one line, an empty one included.
 * @param {string} parsed @param {string} key
 */
const parsedValues = (parsed, key) =>
  parsed.split("\n").flatMap((line) => {
    const separator = line.indexOf(":");
    return separator > 0 &&
      line.slice(0, separator).trim().toLowerCase() === key.toLowerCase()
      ? [collapse(line.slice(separator + 1))]
      : [];
  });

/**
 * Whether Git reads a key's lines as the description writes them: a line
 * for each, and the values the repository's trailer reader takes.
 * @param {string} description @param {string} parsed @param {string} key
 */
const readsAsWritten = (description, parsed, key) => {
  const read = parsedValues(parsed, key);
  const written = descriptionTrailerValues(description, key).map(collapse);
  return (
    keyLines(description, key) <= read.length &&
    JSON.stringify(written.toSorted()) === JSON.stringify(read.toSorted())
  );
};

/**
 * The trailers `git interpret-trailers` reads in a description, the way it
 * reads a squash commit's message: a `---` line is text, not a divider.
 * @param {string} description @param {string} cwd
 */
export const parseTrailers = (description, cwd) =>
  runRepositoryGit({
    arguments: ["interpret-trailers", "--parse", "--no-divider"],
    cwd,
    input: description,
  }).stdout;

/**
 * The acceptance keys whose lines the squash would not keep the way Git
 * reads them.
 * @param {string} description
 * @param {string} parsed `git interpret-trailers --parse` of the description
 * @returns {ReadonlyArray<string>}
 */
const trailerReadFindings = (description, parsed) =>
  acceptanceKeys
    .filter((key) => !readsAsWritten(description, parsed, key))
    .map(
      (key) =>
        `git interpret-trailers does not read every ${key} line as written: put them in a trailer-only last paragraph, after a blank line, each wrapped line indented.`,
    );

/**
 * What the description lacks: its row, its proof, and acceptance trailers
 * the squash keeps the way Git reads them.
 * @param {string} description
 * @param {string} parsed `git interpret-trailers --parse` of the description
 * @returns {ReadonlyArray<string>}
 */
export const descriptionFindings = (description, parsed) => [
  ...(rowPattern.test(description)
    ? []
    : [
        "Name the row: `Row <id>` (`Row sess.fork`), or a `No row: <reason>` line.",
      ]),
  ...(proofPatterns.some((pattern) => pattern.test(description))
    ? []
    : [
        "Name the proof: a test file (`name.test.ts`) or a story (the `fork` story).",
      ]),
  ...trailerReadFindings(description, parsed),
];

/**
 * A `Metrics-Accepted` line for each metric that fails and that the
 * description does not accept.
 * @param {ReadonlyArray<Row>} rows @param {string} description
 * @returns {ReadonlyArray<string>}
 */
export const metricsFindings = (rows, description) => {
  const accepted = parseAcceptances(
    descriptionTrailerValues(description, acceptanceTrailer).join("\n"),
  );
  return rows
    .filter(({ key, verdict }) => verdict === "fail" && !accepted.has(key))
    .map(
      ({ key }) =>
        `Add to the last paragraph: ${acceptanceTrailer}: ${key} <reason>`,
    );
};

/**
 * The rows of the comparison of `head` with `mergeBase` that `pnpm
 * check:changed` stored, or none.
 * @param {string} root @param {string} mergeBase @param {string} head
 * @returns {ReadonlyArray<Row>}
 */
const storedRows = (root, mergeBase, head) => {
  const path = join(
    root,
    metricsDirectory,
    `compare-${mergeBase.slice(0, 12)}-${head.slice(0, 12)}.json`,
  );
  if (!existsSync(path)) return [];
  const document =
    /** @type {Readonly<{ head: Readonly<{ dirty: boolean }>; rows: ReadonlyArray<Row> }>} */ (
      /** @type {unknown} */ (JSON.parse(readFileSync(path, "utf8")))
    );
  return document.head.dirty ? [] : document.rows;
};

/** Each script writes nothing; the note names the file and its writer. */
const generatedChecks = [
  {
    arguments: ["--check"],
    note: "the CLI command tree: `pnpm --filter @maiaos/cli pins:write`",
    script: "apps/cli/scripts/command-tree.mjs",
  },
  {
    arguments: ["--check"],
    note: "llms.txt: `node scripts/quality/documentation/llms-files.mjs`",
    script: "scripts/quality/documentation/llms-files.mjs",
  },
  {
    arguments: [],
    note: "the replay fixtures: services/node/scripts/harness/record-harness-fixtures.mjs",
    script: "services/node/scripts/harness-fixture-scan.mjs",
  },
];

/** @param {string} root @returns {ReadonlyArray<string>} */
const generatedFindings = (root) =>
  generatedChecks.flatMap(({ arguments: arguments_, note, script }) =>
    runCommand({
      arguments: [join(root, script), ...arguments_],
      command: process.execPath,
      cwd: root,
    }).status === 0
      ? []
      : [`Regenerate ${note}`],
  );

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const git = (root, arguments_) => {
  const result = runGit(root, arguments_);
  if (result.status !== 0) {
    throw new Error(`git ${arguments_.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
};

const toLastParagraph = "Add to the last paragraph:";

/**
 * The trailers the commits carry and the description lacks, then a
 * `Growth-Accepted` line past the budget unless one of them already is.
 * @param {Readonly<{ growthAccepted: ReadonlyArray<string>; missing: ReadonlyArray<string>; net: number }>} input
 * @returns {ReadonlyArray<string>}
 */
export const growthFindings = ({ growthAccepted, missing, net }) => [
  ...missing.map((line) => `${toLastParagraph} ${line}`),
  ...(net > failLines &&
  growthAccepted.length === 0 &&
  !missing.some((line) => line.startsWith("Growth-Accepted:"))
    ? [
        `${toLastParagraph} Growth-Accepted: <reason> (net +${String(net)} source lines, budget +${String(failLines)})`,
      ]
    : []),
];

/**
 * Every acceptance the squash needs and the description lacks.
 * @param {Readonly<{ base: string; description: string; head: string; mergeBase: string; root: string }>} input
 * @returns {ReadonlyArray<string>}
 */
const acceptanceFindings = ({ base, description, head, mergeBase, root }) => {
  const { net } = changeGrowth(root, base, "");
  const growthAccepted = descriptionTrailerValues(
    description,
    "Growth-Accepted",
  );
  const missing = missingTrailers(commitLog(root, base), description);
  return [
    ...growthFindings({ growthAccepted, missing, net }),
    ...metricsFindings(storedRows(root, mergeBase, head), description),
  ];
};

/**
 * @typedef {Readonly<{ appId?: number | null; conclusion?: string | null; id: number; name: string; status: string }>} CheckRun
 * @typedef {Readonly<{ context: string; integrationId?: number | null }>} RequiredCheck
 * @typedef {Readonly<{ error: string } | { required: ReadonlyArray<RequiredCheck>; runs: ReadonlyArray<CheckRun>; total: number }>} CiState
 * @typedef {Readonly<{ green: true } | { green: false; reason: string }>} CiProof
 */

/**
 * The newest run of a required check on HEAD, from the app the rule names
 * when it names one. @param {ReadonlyArray<CheckRun>} runs @param {RequiredCheck} check
 */
const latestRun = (runs, { context, integrationId }) =>
  runs
    .filter(
      (run) =>
        run.name === context &&
        (typeof integrationId !== "number" || run.appId === integrationId),
    )
    .toSorted((first, second) => second.id - first.id)
    .at(0);

/**
 * Whether CI proves HEAD in place of the full gate's stamp: the latest run
 * of every check the base branch requires, from the app the rule names,
 * succeeded on HEAD's exact commit. A pending, failed or missing check is
 * no proof, and neither is CI that `gh` failed to read in full.
 * @param {CiState} ci
 * @returns {CiProof}
 */
export const ciProof = (ci) => {
  if ("error" in ci)
    return { green: false, reason: `CI could not be read (${ci.error})` };
  if (ci.runs.length < ci.total)
    return {
      green: false,
      reason: `GitHub lists ${String(ci.total)} check runs on HEAD and returned ${String(ci.runs.length)}`,
    };
  if (ci.required.length === 0)
    return { green: false, reason: "the base branch requires no check" };
  const open = ci.required.flatMap((check) => {
    const latest = latestRun(ci.runs, check);
    const name = `"${check.context}"`;
    if (latest === undefined) return [`${name} is missing`];
    if (latest.status !== "completed") return [`${name} is ${latest.status}`];
    return latest.conclusion === "success"
      ? []
      : [`${name} is ${latest.conclusion ?? "unfinished"}`];
  });
  return open.length === 0
    ? { green: true }
    : { green: false, reason: open.join(", ") };
};

/**
 * The verdict when the full gate left no pass on HEAD's tree: CI stands in
 * when it proves HEAD, and the finding says why it cannot otherwise.
 * @param {CiProof | undefined} proof
 * @param {string} short @param {string} scope
 */
const unstampedVerdict = (proof, short, scope) => {
  if (proof?.green === true)
    return {
      findings: [],
      passed: [
        `CI passed every required check on ${short}, in place of a full gate pass on its tree: ${scope}.`,
      ],
    };
  const unproven =
    proof === undefined ? "" : ` CI cannot stand in: ${proof.reason}.`;
  return {
    findings: [
      `Run \`pnpm check:changed\` on ${short}: no full pass on its tree is recorded, and it lints, typechecks, builds and tests ${scope}.${unproven}`,
    ],
    passed: [],
  };
};

/**
 * The full gate's pass on HEAD's tree, which tested every package the
 * change affects; the quick checks leave a stamp without a time. Without
 * that pass, every required CI check green on HEAD's exact commit stands in
 * for it (the verdict calls `ci` then and no sooner), and the verdict names
 * the proof it used.
 * @param {Readonly<{ ci?: () => CiState; dirty: boolean; head: string; scope: string; stamp: Readonly<{ at: string; seconds?: string }> | undefined }>} input
 */
export const gateVerdict = ({ ci, dirty, head, scope, stamp }) => {
  const short = head.slice(0, 9);
  if (dirty) {
    return {
      findings: [
        `Commit the uncommitted changes on ${short}, then run \`pnpm check:changed\`: its stamp covers HEAD's committed tree alone, and it lints, typechecks, builds and tests ${scope}.`,
      ],
      passed: [],
    };
  }
  if (stamp?.seconds !== undefined)
    return {
      findings: [],
      passed: [`The full gate passed on ${short} at ${stamp.at}: ${scope}.`],
    };
  return unstampedVerdict(
    ci === undefined ? undefined : ciProof(ci()),
    short,
    scope,
  );
};

/** @typedef {(arguments_: ReadonlyArray<string>) => Readonly<{ status: number | null; stderr: string; stdout: string }>} GhRunner */

/**
 * Every page of a GitHub API read through `gh --paginate`, as the JSON
 * values its `--jq` query prints, one per line.
 * @param {GhRunner} gh @param {string} path @param {string} query
 * @returns {ReadonlyArray<Record<string, unknown>>}
 */
const githubValues = (gh, path, query) => {
  const result = gh(["api", "--paginate", path, "--jq", query]);
  if (result.status !== 0)
    throw new Error(result.stderr.trim() || `gh api ${path} failed`);
  const values = result.stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => /** @type {unknown} */ (JSON.parse(line)));
  return /** @type {ReadonlyArray<Record<string, unknown>>} */ (values);
};

/**
 * The checks `main` requires and every check run on `head`, with the count
 * GitHub gives for them; one `gh` call per list unless it spans pages.
 * @param {GhRunner} gh @param {string} head @returns {CiState}
 */
export const ciState = (gh, head) => {
  try {
    const required = githubValues(
      gh,
      "repos/{owner}/{repo}/rules/branches/main?per_page=100",
      '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[] | {context, integrationId: .integration_id}',
    );
    const listed = githubValues(
      gh,
      `repos/{owner}/{repo}/commits/${head}/check-runs?per_page=100`,
      "{total: .total_count}, (.check_runs[] | {appId: .app.id, conclusion, id, name, status})",
    );
    const totals = listed.flatMap(({ total }) =>
      typeof total === "number" ? [total] : [],
    );
    if (totals.length === 0) throw new Error("no check run count");
    return {
      required: /** @type {ReadonlyArray<RequiredCheck>} */ (required),
      runs: /** @type {ReadonlyArray<CheckRun>} */ (
        /** @type {unknown} */ (listed.filter((value) => !("total" in value)))
      ),
      total: Math.max(...totals),
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
};

/** @param {Readonly<{ base: string; head: string; root: string }>} input */
const gateFindings = ({ base, head, root }) =>
  gateVerdict({
    ci: () =>
      ciState(
        (arguments_) =>
          runCommand({
            arguments: [...arguments_],
            command: "gh",
            cwd: root,
            timeoutMilliseconds: 60_000,
          }),
        head,
      ),
    dirty: git(root, ["status", "--porcelain"]).trim() !== "",
    head,
    scope: describeScope(
      resolveChangeScope({ base, environment: process.env, root }),
    ),
    stamp: coveringStamp({ base, root, sha: head }),
  });

const stories = "scripts/benchmarks/stories";

/**
 * The stories a change touches: each with a changed benchmark file named
 * for it (its YAML, its verifier, `<id>.mjs` or `<id>-story.mjs`) or in
 * its cases folder (`cases/<id>/`).
 * @param {ReadonlyArray<string>} ids @param {ReadonlyArray<string>} paths
 * @returns {ReadonlyArray<string>}
 */
export const touchedStories = (ids, paths) => {
  const named = new Set(
    paths
      .filter((path) => path.startsWith("scripts/benchmarks/"))
      .map(
        (path) =>
          /^scripts\/benchmarks\/stories\/cases\/([^/]+)\//u.exec(path)?.[1] ??
          (path.endsWith(".yaml")
            ? basename(path, ".yaml")
            : basename(path).replace(/(?:-story)?(?:\.test)?\.mjs$/u, "")),
      ),
  );
  return ids.filter((id) => named.has(id));
};

/**
 * Where a story's planted mistakes live: its own cases module, whose
 * failures the verifier tests run each, or its own test there.
 * @param {Readonly<{ cases?: boolean; id: string; source: string; tests: string }>} story
 */
const plantedIn = ({ cases = false, id, source, tests }) => {
  if (cases || tests.includes(`verify("${id}"`))
    return "its own planted-mistake test";
  return tests.includes(`"${id}"`) || source.includes("settledNode();")
    ? "the shared missing-outcome mutation alone"
    : "no planted-mistake test";
};

/**
 * Whether canary verification runs a touched story's own verifier, and
 * whether the verifier tests plant a mistake it must catch: a test of its
 * own or a cases module (`stories/cases/<id>.mjs` or `<id>/index.mjs`), or the shared
 * missing-outcome mutation alone.
 * @param {Readonly<{ cases?: boolean; id: string; planned: boolean; runsVerifier: boolean; source: string; tests: string }>} story
 */
export const storyNote = (story) => {
  const { id, planned, runsVerifier } = story;
  if (!planned)
    return `${id}: not in the canary plan; canary verification never runs it.`;
  return `${id}: canary verification ${runsVerifier ? "runs" : "does not run"} its own verifier; verifier tests: ${plantedIn(story)}.`;
};

/** Whether canary verification's KPI for a story runs its verifier. @param {string} id */
const runsOwnVerifier = (id) => {
  const measure = KPIS[id]?.measure;
  return (
    measure !== undefined && "verifies" in measure && measure.verifies === id
  );
};

/**
 * A story's verifier source; a new story may have none yet.
 * @param {string} root @param {string} id
 */
export const verifierSource = (root, id) => {
  const path = join(root, stories, `verifiers/${id}.mjs`);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

/** @param {string} root @param {string} base @returns {ReadonlyArray<string>} */
const storyNotes = (root, base) => {
  const changed = localChangedPaths(root, base);
  const ids = readdirSync(join(root, stories))
    .filter((name) => name.endsWith(".yaml"))
    .map((name) => name.slice(0, -".yaml".length));
  const tests = readFileSync(join(root, stories, "verifiers.test.mjs"), "utf8");
  return touchedStories(ids, "error" in changed ? [] : changed.paths).map(
    (id) =>
      storyNote({
        cases:
          existsSync(join(root, stories, "cases", `${id}.mjs`)) ||
          existsSync(join(root, stories, "cases", id, "index.mjs")),
        id,
        planned: id in CANARY_PLAN,
        runsVerifier: runsOwnVerifier(id),
        source: verifierSource(root, id),
        tests,
      }),
  );
};

/**
 * @typedef {Readonly<{
 *   base: string;
 *   description: string;
 *   environment: Readonly<NodeJS.ProcessEnv>;
 *   root: string;
 *   title?: string;
 * }>} Draft
 */

/**
 * The title's problems as the subject that lands on main, none without one.
 * @param {string | undefined} title @param {string} root
 */
const titleProblems = (title, root) =>
  title === undefined
    ? []
    : checkSubject({
        environment: {
          ["GITHUB_EVENT_NAME"]: "pull_request",
          [titleVariable]: title,
        },
        root,
      }).problems;

/**
 * The title's problems as the subject that lands on main, the public-data
 * rules' on the title and description (a note when it read no term list),
 * and every acceptance the squash needs that the description lacks.
 * @param {Draft} draft
 */
const draftChecks = ({ base, description, environment, root, title }) => {
  const head = git(root, ["rev-parse", "HEAD"]).trim();
  const mergeBase = git(root, ["merge-base", base, "HEAD"]).trim();
  const subject = titleProblems(title, root);
  const text = draftProblems(
    title === undefined ? description : `${title}\n\n${description}`,
    { environment, root },
  );
  return {
    acceptance: acceptanceFindings({
      base,
      description,
      head,
      mergeBase,
      root,
    }),
    head,
    text: [
      ...subject.map((problem) => `Fix the title: ${problem}`),
      ...text.problems.map((problem) => `Remove from the text: ${problem}`),
    ],
    unverified: text.notes,
  };
};

/**
 * What CI's checks of a pull request's title and description would fail,
 * from Git and local files alone: no CI, `gh` or network.
 * @param {Draft} draft
 */
export const textFindings = (draft) => {
  const { acceptance, text, unverified } = draftChecks(draft);
  return {
    findings: [
      ...text,
      ...trailerReadFindings(
        draft.description,
        parseTrailers(draft.description, draft.root),
      ),
      ...acceptance,
    ],
    unverified,
  };
};

/**
 * Every finding for HEAD and the description, and what passed.
 * @param {Draft} draft
 */
export const preCritic = (draft) => {
  const { base, description, root } = draft;
  const { acceptance, head, text, unverified } = draftChecks(draft);
  const gate = gateFindings({ base, head, root });
  return {
    findings: [
      ...descriptionFindings(description, parseTrailers(description, root)),
      ...text,
      ...acceptance,
      ...gate.findings,
      ...generatedFindings(root),
    ],
    passed: [...gate.passed, ...storyNotes(root, base)],
    unverified,
  };
};

const usage =
  "Usage: node scripts/quality/gate/pre-critic.mjs <description-file> [--base <ref>] [--title <title>] [--text]";

/** @param {ReadonlyArray<string>} arguments_ */
const parseArguments = (arguments_) => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...arguments_],
    options: {
      base: { type: "string" },
      text: { type: "boolean" },
      title: { type: "string" },
    },
  });
  const [file, ...rest] = positionals;
  if (file === undefined || rest.length > 0) throw new Error(usage);
  return { ...values, file };
};

/**
 * Prints the verdict and returns the exit code: 1 on a finding, 2 when it read
 * no term list (`pnpm public:check-text`'s code), 0 when ready.
 * @param {Readonly<{ findings: ReadonlyArray<string>; passed?: ReadonlyArray<string>; textOnly: boolean; unverified: ReadonlyArray<string> }>} verdict
 */
const report = ({ findings, passed = [], textOnly, unverified }) => {
  passed.forEach((line) => {
    console.info(`ok ${line}`);
  });
  unverified.forEach((line) => {
    console.warn(`unverified ${line}`);
  });
  findings.forEach((line) => {
    console.error(`FIX ${line}`);
  });
  const ready = textOnly
    ? "The title and description pass the checks CI runs on them."
    : "Ready for a critic.";
  if (findings.length > 0) {
    console.info(
      `${String(findings.length)} finding(s) to fix before ${textOnly ? "posting the text" : "asking for a critic"}.`,
    );
    return 1;
  }
  if (unverified.length > 0) {
    console.info(
      "Unverified: name the term list in MAIA_GEN_DENYLIST_FILE and run again.",
    );
    return 2;
  }
  console.info(ready);
  return 0;
};

if (isDirectRun(import.meta.url)) {
  try {
    const {
      base = defaultBase(repositoryRoot),
      file,
      text: textOnly = false,
      title,
    } = parseArguments(process.argv.slice(2));
    const draft = {
      base,
      description: readFileSync(file, "utf8"),
      environment: process.env,
      root: repositoryRoot,
      ...(title === undefined ? {} : { title }),
    };
    process.exitCode = report({
      ...(textOnly ? textFindings(draft) : preCritic(draft)),
      textOnly,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
