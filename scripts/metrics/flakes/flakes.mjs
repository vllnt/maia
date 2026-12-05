import console from "node:console";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun } from "../../dev/environment.mjs";
import { fetchGitHubJson, repositoryApiUrl } from "../../lib/github-api.mjs";

/**
 * `pnpm metrics:flakes`: the tests that failed and then passed on the same
 * commit in the last runs of the CI workflow (docs/contributing/testing.mdx#flaky-tests).
 * A run that ended green on a later attempt failed on an earlier one with the
 * same commit, so whatever failed then is a flake. It reads the jobs that
 * failed in the attempts before the green one and the failure annotations each
 * left: a Vitest failure names its test (`file > suite > test`), and the Linux
 * process host names a failed scenario `FAILED <build> <scenario>`. A failed
 * job with no such annotation counts under its own name. One request per 100
 * runs, then one per green rerun and one per failed job; nothing else.
 */

/** @typedef {import("../../lib/github-api.mjs").FetchJson} FetchJson */
/** @typedef {Readonly<{ attempt: number; id: number; sha: string }>} RerunPassed */
/** @typedef {Readonly<{ failure: string; job: string; run: number; sha: string; test: string }>} Flake */
/** @typedef {Readonly<{ failures: number; job: string; lastFailure: string; runs: ReadonlyArray<number>; test: string }>} FlakeSummary */

export const usage =
  "Usage: GITHUB_TOKEN=<token> pnpm metrics:flakes [--runs <1-1000, default 300>] [--json]";

const pageSize = 100;

const workflow = "ci.yml";
const resultJob = "CI result";

/** @param {unknown} value @param {string} key */
const field = (value, key) =>
  typeof value === "object" && value !== null
    ? /** @type {unknown} */ (Reflect.get(value, key))
    : undefined;

/** @param {unknown} value @param {string} key @returns {ReadonlyArray<unknown>} */
const list = (value, key) => {
  const items = key === "" ? value : field(value, key);
  return Array.isArray(items) ? items : [];
};

/**
 * The runs of a page that ended green on a later attempt.
 * @param {unknown} page a `GET .../actions/workflows/<file>/runs` answer
 * @returns {ReadonlyArray<RerunPassed>}
 */
export const rerunPassedRuns = (page) =>
  list(page, "workflow_runs").flatMap((run) => {
    const attempt = field(run, "run_attempt");
    const id = field(run, "id");
    const sha = field(run, "head_sha");
    return field(run, "conclusion") === "success" &&
      typeof attempt === "number" &&
      attempt > 1 &&
      typeof id === "number" &&
      typeof sha === "string"
      ? [{ attempt, id, sha }]
      : [];
  });

/**
 * The jobs that failed in an attempt, without the job that sums up the
 * others.
 * @param {unknown} page a `GET .../runs/<id>/attempts/<n>/jobs` answer
 * @returns {ReadonlyArray<Readonly<{ id: number; name: string }>>}
 */
export const failedJobs = (page) =>
  list(page, "jobs").flatMap((job) => {
    const id = field(job, "id");
    const name = field(job, "name");
    return field(job, "conclusion") === "failure" &&
      typeof id === "number" &&
      typeof name === "string" &&
      name !== resultJob
      ? [{ id, name }]
      : [];
  });

const shellFailure = /^FAILED (\S+ \S+)$/u;

/**
 * The tests a job's failure annotations name, with the first line of each
 * failure: Vitest titles hold ` > `, a Linux process host scenario starts
 * with `FAILED `. A job whose failures name no test gives none.
 * @param {unknown} annotations a `GET .../check-runs/<id>/annotations` answer
 * @returns {ReadonlyArray<Readonly<{ failure: string; test: string }>>}
 */
export const failedTests = (annotations) =>
  list(annotations, "").flatMap((annotation) => {
    const title = field(annotation, "title");
    const message = field(annotation, "message");
    if (field(annotation, "annotation_level") !== "failure") return [];
    if (typeof title !== "string") return [];
    const test = title.includes(" > ") ? title : shellFailure.exec(title)?.[1];
    if (test === undefined) return [];
    const failure =
      typeof message === "string" ? (message.split("\n")[0] ?? "") : "";
    return [{ failure, test }];
  });

/**
 * One line per test, the most frequent first, then by name. A test counts
 * once per run, whatever its errors or attempts there; the job and the
 * failure shown are those of its newest run.
 * @param {ReadonlyArray<Flake>} flakes newest run first
 * @returns {ReadonlyArray<FlakeSummary>}
 */
export const summarizeFlakes = (flakes) => {
  /** @type {Map<string, FlakeSummary>} */
  const byTest = new Map();
  flakes.forEach(({ failure, job, run, test }) => {
    const known = byTest.get(test);
    if (known?.runs.includes(run) === true) return;
    byTest.set(test, {
      failures: (known?.failures ?? 0) + 1,
      job: known?.job ?? job,
      lastFailure: known?.lastFailure ?? failure,
      runs: [...(known?.runs ?? []), run],
      test,
    });
  });
  return [...byTest.values()].toSorted(
    (left, right) =>
      right.failures - left.failures || left.test.localeCompare(right.test),
  );
};

/** @typedef {(path: string) => Promise<unknown>} Get */

/**
 * Runs `step` on each item in turn, so the requests go one at a time.
 * @template Item, Result
 * @param {ReadonlyArray<Item>} items
 * @param {(item: Item) => Promise<ReadonlyArray<Result>>} step
 * @returns {Promise<ReadonlyArray<Result>>}
 */
const inTurn = (items, step) =>
  items.reduce(
    async (done, item) => [...(await done), ...(await step(item))],
    /** @type {Promise<ReadonlyArray<Result>>} */ (Promise.resolve([])),
  );

/**
 * The runs among the last `runs` of the CI workflow that ended green on a
 * later attempt: one request per 100 runs.
 * @param {Get} get @param {number} runs
 */
const recentRerunsPassed = async (get, runs) => {
  const pages = await inTurn(
    Array.from({ length: Math.ceil(runs / pageSize) }, (_, index) => index + 1),
    async (page) => [
      await get(
        `actions/workflows/${workflow}/runs?per_page=${String(pageSize)}&page=${String(page)}`,
      ),
    ],
  );
  return rerunPassedRuns({
    ["workflow_runs"]: pages
      .flatMap((page) => list(page, "workflow_runs"))
      .slice(0, runs),
  });
};

/**
 * The flakes one failed job left: its tests, or the job itself.
 * @param {Get} get @param {Readonly<{ id: number; name: string }>} job
 * @param {RerunPassed} run
 * @returns {Promise<ReadonlyArray<Flake>>}
 */
const jobFlakes = async (get, { id, name }, run) => {
  const tests = failedTests(
    await get(`check-runs/${String(id)}/annotations?per_page=100`),
  );
  return (tests.length === 0 ? [{ failure: "", test: name }] : tests).map(
    ({ failure, test }) => ({
      failure,
      job: name,
      run: run.id,
      sha: run.sha,
      test,
    }),
  );
};

/**
 * The flakes of every attempt before the green one: one request per attempt
 * and one per failed job.
 * @param {Get} get @param {RerunPassed} run
 */
const runFlakes = (get, run) =>
  inTurn(
    Array.from({ length: run.attempt - 1 }, (_, index) => index + 1),
    async (attempt) =>
      inTurn(
        failedJobs(
          await get(
            `actions/runs/${String(run.id)}/attempts/${String(attempt)}/jobs?per_page=100`,
          ),
        ),
        (job) => jobFlakes(get, job, run),
      ),
  );

/**
 * The flakes in the last `runs` runs of the CI workflow, newest run first.
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; fetchJson?: FetchJson; runs: number }>} input
 * @returns {Promise<ReadonlyArray<Flake>>}
 */
export const collectFlakes = async ({
  environment,
  fetchJson = fetchGitHubJson,
  runs,
}) => {
  const token = environment.GITHUB_TOKEN ?? "";
  if (token === "") throw new Error(`GITHUB_TOKEN is not set. ${usage}`);
  /** @type {Get} */
  const get = (path) =>
    fetchJson(repositoryApiUrl(environment, path), token).catch(
      (/** @type {unknown} */ error) => {
        throw new Error(
          `${path}: ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    );
  const passed = await recentRerunsPassed(get, runs);
  return inTurn(passed, (run) => runFlakes(get, run));
};

/** @param {ReadonlyArray<FlakeSummary>} summaries @param {number} runs */
const renderSummaries = (summaries, runs) =>
  summaries.length === 0
    ? `No test failed and then passed on the same commit in the last ${String(runs)} CI runs.`
    : [
        `Tests that failed and then passed on the same commit in the last ${String(runs)} CI runs:`,
        ...summaries.map(
          ({ failures, job, lastFailure, runs: ids, test }) =>
            `- ${String(failures)}x ${test} (${job}; runs ${ids.join(", ")})${lastFailure === "" ? "" : `\n    ${lastFailure}`}`,
        ),
      ].join("\n");

/** @param {string | undefined} value */
const parseRuns = (value) => {
  const runs = Number(value ?? "300");
  if (!Number.isInteger(runs) || runs < 1 || runs > 1000) {
    throw new Error(`--runs takes a whole number from 1 to 1000. ${usage}`);
  }
  return runs;
};

if (isDirectRun(import.meta.url)) {
  try {
    const { values } = parseArgs({
      options: { json: { type: "boolean" }, runs: { type: "string" } },
      strict: true,
    });
    const runs = parseRuns(values.runs);
    const summaries = summarizeFlakes(
      await collectFlakes({
        environment: {
          ...process.env,
          ["GITHUB_REPOSITORY"]: process.env.GITHUB_REPOSITORY ?? "vllnt/maia",
        },
        runs,
      }),
    );
    console.info(
      values.json === true
        ? JSON.stringify(summaries, undefined, 2)
        : renderSummaries(summaries, runs),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
