import assert from "node:assert/strict";
import test from "node:test";

import { acceptingDescription } from "./github-api.mjs";

/** @param {Readonly<NodeJS.ProcessEnv>} [overrides] */
const pullRequestEnvironment = (overrides = {}) => ({
  ["GITHUB_REF"]: "refs/pull/7/merge",
  ["GITHUB_REPOSITORY"]: "owner/repository",
  ["GITHUB_TOKEN"]: "test-token",
  ...overrides,
});

/** @param {unknown} answer */
const recordingFetch = (answer) => {
  /** @type {Array<string>} */
  const requests = [];
  /** @type {import("./github-api.mjs").FetchJson} */
  const fetchJson = (url) => {
    requests.push(url.href);
    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve(answer);
  };
  return { fetchJson, requests };
};

void test("reads the description of the pull request a run tests", async () => {
  const { fetchJson, requests } = recordingFetch({ body: "Text." });
  assert.equal(
    await acceptingDescription(pullRequestEnvironment(), fetchJson),
    "Text.",
  );
  assert.deepEqual(requests, [
    "https://api.github.com/repos/owner/repository/pulls/7",
  ]);
});

void test("reads no description outside a pull request", async () => {
  const { fetchJson, requests } = recordingFetch({ body: "Text." });
  await Promise.all(
    [{}, { ["GITHUB_REF"]: "refs/heads/gh-readonly-queue/main/pr-7-a" }].map(
      async (environment) => {
        assert.equal(await acceptingDescription(environment, fetchJson), "");
      },
    ),
  );
  assert.deepEqual(requests, []);
});

void test("reads an unreadable description as empty, with a warning, so the commits alone accept", async () => {
  await Promise.all(
    [
      [{}, new Error("HTTP 404"), /HTTP 404/u],
      [{ ["GITHUB_TOKEN"]: "" }, { body: "Text." }, /GITHUB_TOKEN/u],
      [{}, { body: 7 }, /body/u],
    ].map(async ([overrides, answer, reason]) => {
      const { fetchJson } = recordingFetch(answer);
      /** @type {Array<string>} */
      const warnings = [];
      assert.equal(
        await acceptingDescription(
          pullRequestEnvironment(/** @type {NodeJS.ProcessEnv} */ (overrides)),
          fetchJson,
          (line) => {
            warnings.push(line);
          },
        ),
        "",
      );
      assert.equal(warnings.length, 1);
      assert.match(String(warnings[0]), /^::warning::/u);
      assert.match(String(warnings[0]), /** @type {RegExp} */ (reason));
    }),
  );
});
