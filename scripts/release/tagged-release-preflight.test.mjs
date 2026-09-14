import assert from "node:assert/strict";
import test from "node:test";
import { URL } from "node:url";

import {
  assertLocalReleaseGitEvidence,
  assertNoRetiredReleaseClosure,
  BLOCKED_STABLE_TAG,
  classifyReleaseRef,
  fetchTrustedCiRun,
  retiredReleaseClosureFindings,
  selectTrustedCiRun,
} from "./tagged-release-preflight.mjs";

const sha = "61321b2d34b7eefcba4045cb4263bce01258f21f";
const ref = "refs/tags/v0.1.0-canary.7";
const repository = "maiaos/maiaos";

const successfulCiRun = Object.freeze(
  Object.fromEntries([
    ["conclusion", "success"],
    ["event", "push"],
    ["head_branch", "main"],
    ["head_repository", Object.fromEntries([["full_name", repository]])],
    ["head_sha", sha],
    ["id", 42],
  ]),
);
const rejectedCiRunSets = Object.freeze([
  [],
  [{ ...successfulCiRun, conclusion: "failure" }],
  [{ ...successfulCiRun, event: "pull_request" }],
  [
    {
      ...successfulCiRun,
      ["head_repository"]: Object.fromEntries([["full_name", "fork/maiaos"]]),
    },
  ],
  [{ ...successfulCiRun, ["head_sha"]: "a".repeat(40) }],
]);
const expectedCiQuery = Object.fromEntries([
  ["branch", "main"],
  ["event", "push"],
  ["head_sha", sha],
  ["per_page", "100"],
  ["status", "completed"],
]);

/** @param {ReadonlyArray<unknown>} values */
const workflowPayload = (values) =>
  Object.fromEntries([["workflow_runs", values]]);

void test("accepts only the numbered 0.1.0 canary tag grammar", () => {
  assert.deepEqual(classifyReleaseRef(ref), {
    channel: "canary",
    publish: true,
    tag: "v0.1.0-canary.7",
    version: "0.1.0-canary.7",
  });
  [
    "refs/heads/main",
    "refs/tags/v0.1.0-canary.0",
    "refs/tags/v0.1.0-canary.01",
    "refs/tags/v0.1.0-canary.1a",
    "refs/tags/v0.1.1-canary.1",
    "refs/tags/0.1.0-canary.1",
  ].forEach((candidate) => {
    assert.throws(() => classifyReleaseRef(candidate), /positive integer/u);
  });
});

void test("recognizes the future stable tag but keeps publication blocked", () => {
  assert.deepEqual(classifyReleaseRef(`refs/tags/${BLOCKED_STABLE_TAG}`), {
    channel: "stable-blocked",
    publish: false,
    tag: "v0.1.0",
    version: "0.1.0",
  });
});

/** @param {{ ancestry?: number; tagSha?: string }} [changes] */
const gitRunner =
  ({ ancestry = 0, tagSha = sha } = {}) =>
  /** @param {ReadonlyArray<string>} arguments_ */
  (arguments_) => {
    if (arguments_[0] === "merge-base") {
      return { status: ancestry, stderr: "", stdout: "" };
    }
    if (arguments_[0] === "cat-file") {
      return { status: 0, stderr: "", stdout: "commit\n" };
    }
    return {
      status: 0,
      stderr: "",
      stdout: arguments_[2]?.startsWith("refs/tags/")
        ? `${tagSha}\n`
        : `${sha}\n`,
    };
  };

void test("binds the lightweight tag and checkout to a main ancestor", () => {
  assert.equal(
    assertLocalReleaseGitEvidence({ ref, run: gitRunner(), sha }).version,
    "0.1.0-canary.7",
  );
  assert.throws(
    () =>
      assertLocalReleaseGitEvidence({
        ref,
        run: gitRunner({ ancestry: 1 }),
        sha,
      }),
    /not an ancestor/u,
  );
});

void test("rejects a tag resolving to the wrong exact SHA", () => {
  assert.throws(
    () =>
      assertLocalReleaseGitEvidence({
        ref,
        run: gitRunner({ tagSha: "a".repeat(40) }),
        sha,
      }),
    /same exact commit/u,
  );
});

void test("requires successful same-repository push CI for the exact commit", () => {
  assert.equal(
    selectTrustedCiRun({
      payload: workflowPayload([successfulCiRun]),
      repository,
      sha,
    }).id,
    42,
  );
  rejectedCiRunSets.forEach((workflowRuns) => {
    assert.throws(
      () =>
        selectTrustedCiRun({
          payload: workflowPayload(workflowRuns),
          repository,
          sha,
        }),
      /No successful trusted CI run/u,
    );
  });
});

void test("queries completed push CI once with exact filters", async () => {
  let observedUrl = "";
  const run = await fetchTrustedCiRun({
    apiUrl: "https://api.github.test",
    fetchImplementation: (url) => {
      observedUrl = String(url);
      return Promise.resolve(
        new globalThis.Response(
          JSON.stringify(workflowPayload([successfulCiRun])),
        ),
      );
    },
    repository,
    sha,
    token: "workflow-token-fixture",
  });
  assert.equal(run.id, 42);
  const url = new URL(observedUrl);
  assert.equal(
    url.pathname,
    "/repos/maiaos/maiaos/actions/workflows/ci.yml/runs",
  );
  assert.deepEqual(Object.fromEntries(url.searchParams), expectedCiQuery);
});

void test("detects a retired package through both closure and manifest edges", () => {
  const packages = [
    { directory: "packages/local-ipc", id: "@maiaos/local-ipc" },
    { directory: "packages/sdk", id: "@maiaos/sdk" },
  ];
  const manifests = new Map([
    ["@maiaos/local-ipc", { dependencies: {} }],
    [
      "@maiaos/sdk",
      {
        dependencies: Object.fromEntries([
          ["@maiaos/local-ipc", "workspace:*"],
        ]),
      },
    ],
  ]);
  assert.deepEqual(retiredReleaseClosureFindings({ manifests, packages }), [
    "@maiaos/local-ipc is in the release closure",
    "@maiaos/sdk dependencies references @maiaos/local-ipc",
  ]);
});

void test("the repository canary closure excludes retired packages and dependencies", () => {
  assert.doesNotThrow(() => {
    assertNoRetiredReleaseClosure();
  });
});
