import assert from "node:assert/strict";
import test from "node:test";

import {
  collectFlakes,
  failedJobs,
  failedTests,
  rerunPassedRuns,
  summarizeFlakes,
} from "./flakes.mjs";

const vitestTitle = "src/a.test.ts > outer > waits on a socket";

/** @param {number} id @param {number} attempt @param {string} conclusion */
const run = (id, attempt, conclusion) => ({
  conclusion,
  ["head_sha"]: String(id).padEnd(40, "0"),
  id,
  ["run_attempt"]: attempt,
});

void test("a run is a flake candidate when it ended green on a later attempt", () => {
  assert.deepEqual(
    rerunPassedRuns({
      ["workflow_runs"]: [
        run(1, 2, "success"),
        run(2, 1, "success"),
        run(3, 3, "failure"),
        run(4, 3, "success"),
        { id: 5 },
      ],
    }),
    [
      { attempt: 2, id: 1, sha: run(1, 2, "success").head_sha },
      { attempt: 3, id: 4, sha: run(4, 3, "success").head_sha },
    ],
  );
  assert.deepEqual(rerunPassedRuns({}), []);
});

void test("the failed jobs leave out the job that only reports the others", () => {
  assert.deepEqual(
    failedJobs({
      jobs: [
        { conclusion: "failure", id: 1, name: "macOS process host" },
        { conclusion: "failure", id: 2, name: "CI result" },
        { conclusion: "success", id: 3, name: "Lint" },
      ],
    }),
    [{ id: 1, name: "macOS process host" }],
  );
});

const annotations = [
  {
    ["annotation_level"]: "failure",
    message: "Error: Test timed out in 5000ms.\nIf this is...",
    title: vitestTitle,
  },
  {
    ["annotation_level"]: "failure",
    message: "the scenario failed",
    title: "FAILED maia-process-host-sanitized vendor-limits",
  },
  {
    ["annotation_level"]: "failure",
    message: "Process completed with exit code 1.",
  },
  {
    ["annotation_level"]: "warning",
    message: "x",
    title: "Quarantined test failed",
  },
  { ["annotation_level"]: "failure", title: "FAILED one-word" },
];

void test("a failure annotation names a Vitest test or a Linux process host scenario, and nothing else counts", () => {
  assert.deepEqual(failedTests(annotations), [
    { failure: "Error: Test timed out in 5000ms.", test: vitestTitle },
    {
      failure: "the scenario failed",
      test: "maia-process-host-sanitized vendor-limits",
    },
  ]);
});

void test("the summary counts each test once per run, the most frequent first, as its newest run shows it", () => {
  const flake = { failure: "timed out", job: "node 6/6", sha: "a" };
  assert.deepEqual(
    summarizeFlakes([
      { ...flake, run: 3, test: "b" },
      { ...flake, failure: "older", run: 1, test: "a" },
      { ...flake, failure: "a second error", run: 1, test: "a" },
      { ...flake, job: "node 1/6", run: 4, test: "a" },
    ]),
    [
      {
        failures: 2,
        job: "node 6/6",
        lastFailure: "older",
        runs: [1, 4],
        test: "a",
      },
      {
        failures: 1,
        job: "node 6/6",
        lastFailure: "timed out",
        runs: [3],
        test: "b",
      },
    ],
  );
});

/**
 * A GitHub API that answers each path from `answers` and records the
 * requests.
 * @param {Readonly<Record<string, unknown>>} answers
 */
const fakeApi = (answers) => {
  /** @type {Array<string>} */
  const requests = [];
  /** @type {import("../../lib/github-api.mjs").FetchJson} */
  const fetchJson = (url, token) => {
    assert.equal(token, "test-token");
    const path =
      url.pathname.replace("/repos/owner/repository/", "") + url.search;
    requests.push(path);
    return path in answers
      ? Promise.resolve(answers[path])
      : Promise.reject(new Error(`HTTP 404 ${path}`));
  };
  return { fetchJson, requests };
};

const environment = {
  ["GITHUB_REPOSITORY"]: "owner/repository",
  ["GITHUB_TOKEN"]: "test-token",
};

/** A run that turned green on its second attempt, with 2 failed jobs in its first. */
const rerunAnswers = {
  ["actions/runs/9/attempts/1/jobs?per_page=100"]: {
    jobs: [
      { conclusion: "failure", id: 91, name: "Package tests (node 6/6)" },
      { conclusion: "failure", id: 92, name: "Web E2E" },
      { conclusion: "failure", id: 93, name: "CI result" },
    ],
  },
  ["actions/workflows/ci.yml/runs?per_page=100&page=1"]: {
    ["workflow_runs"]: [run(9, 2, "success"), run(8, 1, "success")],
  },
  ["check-runs/91/annotations?per_page=100"]: [
    {
      ["annotation_level"]: "failure",
      message: "Error: Test timed out in 5000ms.",
      title: vitestTitle,
    },
  ],
  ["check-runs/92/annotations?per_page=100"]: [],
};

void test("collects the failures of the attempt before each green rerun, one request per page, rerun and failed job", async () => {
  const { fetchJson, requests } = fakeApi(rerunAnswers);
  const sha = run(9, 2, "success").head_sha;
  assert.deepEqual(await collectFlakes({ environment, fetchJson, runs: 2 }), [
    {
      failure: "Error: Test timed out in 5000ms.",
      job: "Package tests (node 6/6)",
      run: 9,
      sha,
      test: vitestTitle,
    },
    { failure: "", job: "Web E2E", run: 9, sha, test: "Web E2E" },
  ]);
  assert.equal(requests.length, 4);
});

void test("reads as many pages as the run count needs and no run past it", async () => {
  const page = (/** @type {number} */ first) => ({
    ["workflow_runs"]: Array.from({ length: 100 }, (_, index) =>
      run(first + index, 1, "success"),
    ),
  });
  const { fetchJson, requests } = fakeApi({
    ["actions/runs/1150/attempts/1/jobs?per_page=100"]: { jobs: [] },
    ["actions/workflows/ci.yml/runs?per_page=100&page=1"]: page(1000),
    ["actions/workflows/ci.yml/runs?per_page=100&page=2"]: {
      ["workflow_runs"]: [
        ...page(1100).workflow_runs.slice(0, 50),
        run(1150, 2, "success"),
        run(1151, 2, "success"),
      ],
    },
  });
  assert.deepEqual(
    await collectFlakes({ environment, fetchJson, runs: 151 }),
    [],
  );
  assert.deepEqual(requests.toSorted(), [
    "actions/runs/1150/attempts/1/jobs?per_page=100",
    "actions/workflows/ci.yml/runs?per_page=100&page=1",
    "actions/workflows/ci.yml/runs?per_page=100&page=2",
  ]);
});

void test("reads every attempt before the green one", async () => {
  const { fetchJson, requests } = fakeApi({
    ["actions/runs/7/attempts/1/jobs?per_page=100"]: {
      jobs: [{ conclusion: "failure", id: 71, name: "Web E2E" }],
    },
    ["actions/runs/7/attempts/2/jobs?per_page=100"]: { jobs: [] },
    ["actions/workflows/ci.yml/runs?per_page=100&page=1"]: {
      ["workflow_runs"]: [run(7, 3, "success")],
    },
    ["check-runs/71/annotations?per_page=100"]: [],
  });
  const flakes = await collectFlakes({ environment, fetchJson, runs: 1 });
  assert.deepEqual(
    flakes.map(({ test: name }) => name),
    ["Web E2E"],
  );
  assert.equal(requests.length, 4);
});

void test("refuses to run without a token and fails on an API error", async () => {
  const { fetchJson, requests } = fakeApi({});
  await assert.rejects(
    collectFlakes({ environment: {}, fetchJson, runs: 1 }),
    /GITHUB_TOKEN is not set/u,
  );
  assert.deepEqual(requests, []);
  await assert.rejects(
    collectFlakes({ environment, fetchJson, runs: 1 }),
    /^Error: actions\/workflows\/ci\.yml\/runs\?per_page=100&page=1: HTTP 404/u,
  );
});
