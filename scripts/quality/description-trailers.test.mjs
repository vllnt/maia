import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import {
  commitVerbatim,
  initializeFixtureRepository,
  runCommand,
  runIsolatedGit,
} from "../lib/process.mjs";

import {
  checkDescriptionTrailers,
  commitLog,
  missingTrailers,
  trailerParagraph,
} from "./description-trailers.mjs";

const growth = "Growth-Accepted: a new slice";
const metrics = "Metrics-Accepted: cli.standalone.bytes The hold adds 2 KiB";

/** The commits of a change as `git log -z --format=%B` prints them. @param {ReadonlyArray<string>} messages */
const logOf = (...messages) => messages.join("\0");

void test("passes when the commits carry no acceptance trailer", () => {
  assert.deepEqual(missingTrailers(logOf("feat: a\n\nBody."), ""), []);
  assert.deepEqual(
    missingTrailers(logOf("feat: a\n\nSigned-off-by: x"), `Text\n\n${growth}`),
    [],
  );
  assert.deepEqual(missingTrailers("", "anything"), []);
});

void test("passes when the last paragraph of the description repeats each trailer", () => {
  const log = logOf(`feat: a\n\n${growth}`, `fix: b\n\n${metrics}`);
  assert.deepEqual(
    missingTrailers(log, `## What\n\nText.\n\n${growth}\n${metrics}`),
    [],
  );
  assert.deepEqual(
    missingTrailers(log, `Text.\n\n${metrics}\nOther: kept\n${growth}`),
    [],
  );
});

void test("names a trailer that a commit message alone carries", () => {
  const log = logOf(`feat: a\n\n${growth}`);
  assert.deepEqual(missingTrailers(log, "## What\n\nText."), [growth]);
  assert.deepEqual(missingTrailers(log, ""), [growth]);
});

void test("names both keys, in key order, once each", () => {
  const log = logOf(
    `feat: a\n\n${metrics}`,
    `feat: b\n\n${growth}`,
    `feat: c\n\n${growth}`,
  );
  assert.deepEqual(missingTrailers(log, "Text."), [growth, metrics]);
  assert.deepEqual(missingTrailers(log, `Text.\n\n${growth}`), [metrics]);
  assert.deepEqual(missingTrailers(log, `Text.\n\n${metrics}`), [growth]);
});

void test("finds a trailer in the middle of a squashed commit message", () => {
  const squashed = `feat: all (#1)\n\n* feat: first\n\n${growth}\n\n* docs: later\n\nProse.`;
  assert.deepEqual(missingTrailers(logOf(squashed), "Text."), [growth]);
});

void test("a trailer above the last paragraph of the description does not count", () => {
  const log = logOf(`feat: a\n\n${growth}`);
  assert.deepEqual(missingTrailers(log, `${growth}\n\nClosing text.`), [
    growth,
  ]);
  assert.deepEqual(missingTrailers(log, `${growth}\n\n## Checks`), [growth]);
});

void test("a last paragraph with a line that is not a trailer has no trailers", () => {
  const log = logOf(`feat: a\n\n${growth}`);
  assert.deepEqual(missingTrailers(log, `Text.\n\nSome prose\n${growth}`), [
    growth,
  ]);
  assert.deepEqual(missingTrailers(log, `Text.\n\n${growth}\nand then prose`), [
    growth,
  ]);
});

void test("an instruction budget or size acceptance in a commit alone fails, as the squash drops it", () => {
  [
    "Instruction-Budget-Accepted: AGENTS.md: one rule needs it",
    "Size-Accepted: a.ts a fix",
  ].forEach((budget) => {
    const log = logOf(`docs: grow\n\n${budget}`);
    assert.deepEqual(missingTrailers(log, "Text."), [budget]);
    assert.deepEqual(missingTrailers(log, `Text.\n\n${budget}`), []);
  });
});

void test("compares the key ignoring case and the value after collapsing whitespace", () => {
  const log = logOf(
    "feat: a\n\nGrowth-Accepted: a   new\tslice\nMetrics-Accepted: key\n  folded reason",
  );
  assert.deepEqual(
    missingTrailers(
      log,
      "Text.\n\ngrowth-accepted:  a new slice \nMETRICS-ACCEPTED : key folded   reason",
    ),
    [],
  );
  assert.deepEqual(
    missingTrailers(log, "Text.\n\nGrowth-Accepted: A new slice"),
    ["Growth-Accepted: a new slice", "Metrics-Accepted: key folded reason"],
  );
});

void test("reads a description that GitHub wrote with CRLF line ends and trailing blank lines", () => {
  const log = logOf(`feat: a\n\n${growth}`);
  assert.deepEqual(
    missingTrailers(log, `## What\r\n\r\nText.\r\n\r\n${growth}\r\n`),
    [],
  );
  assert.deepEqual(
    missingTrailers(log, `## What\r\n\r\n${growth}\r\n\r\n  \r\n\r\n`),
    [],
  );
  assert.deepEqual(missingTrailers(log, `${growth}\r\n\r\nClosing.\r\n`), [
    growth,
  ]);
});

/** @param {Readonly<NodeJS.ProcessEnv>} [overrides] */
const pullRequestEnvironment = (overrides = {}) => ({
  ["GITHUB_REF"]: "refs/pull/7/merge",
  ["GITHUB_REPOSITORY"]: "owner/repository",
  ["GITHUB_TOKEN"]: "test-token",
  ...overrides,
});

/**
 * A fetch function that records each request and answers with JSON text, as
 * the API does, or fails with an error.
 * @param {Error | string} answer
 */
const recordingFetch = (answer) => {
  /** @type {Array<Readonly<{ token: string; url: string }>>} */
  const requests = [];
  /** @type {import("../lib/github-api.mjs").FetchJson} */
  const fetchJson = (url, token) => {
    requests.push({ token, url: url.href });
    return typeof answer === "string"
      ? Promise.resolve(/** @type {unknown} */ (JSON.parse(answer)))
      : Promise.reject(answer);
  };
  return { fetchJson, requests };
};

/** The body of a pull request that holds `text`. @param {string} text */
const bodyOf = (text) => JSON.stringify({ body: text });

const carrying = logOf(`feat: a\n\n${growth}`);

void test("makes no API call and passes when the commits carry no trailer", async () => {
  const { fetchJson, requests } = recordingFetch(new Error("unexpected"));
  const verdict = await checkDescriptionTrailers({
    environment: {},
    fetchJson,
    log: logOf("feat: a\n\nBody."),
  });
  assert.equal(verdict.failed, false);
  assert.match(verdict.message, /no acceptance trailer/u);
  assert.deepEqual(requests, []);
});

void test("reads the description of the pull request and passes when it repeats the trailer", async () => {
  const { fetchJson, requests } = recordingFetch(
    bodyOf(`Text.\r\n\r\n${growth}\r\n`),
  );
  const verdict = await checkDescriptionTrailers({
    environment: pullRequestEnvironment(),
    fetchJson,
    log: carrying,
  });
  assert.equal(verdict.failed, false);
  assert.match(verdict.message, /last paragraph/u);
  assert.deepEqual(requests, [
    {
      token: "test-token",
      url: "https://api.github.com/repos/owner/repository/pulls/7",
    },
  ]);
});

void test("fails naming each missing line and the fix", async () => {
  const { fetchJson } = recordingFetch(bodyOf(`${growth}\n\nClosing text.`));
  const verdict = await checkDescriptionTrailers({
    environment: pullRequestEnvironment(),
    fetchJson,
    log: logOf(`feat: a\n\n${growth}`, `feat: b\n\n${metrics}`),
  });
  assert.equal(verdict.failed, true);
  const fix =
    "Add this line to the last paragraph of the pull request description, then rerun this job: ";
  assert.ok(verdict.message.includes(`${fix}${growth}`), verdict.message);
  assert.ok(verdict.message.includes(`${fix}${metrics}`), verdict.message);
});

void test("reads an empty or null body as an empty description, not as an error", async () => {
  await Promise.all(
    ['{"body":null}', '{"body":""}'].map(async (answer) => {
      const { fetchJson } = recordingFetch(answer);
      const verdict = await checkDescriptionTrailers({
        environment: pullRequestEnvironment(),
        fetchJson,
        log: carrying,
      });
      assert.equal(verdict.failed, true, answer);
      assert.match(verdict.message, /Growth-Accepted: a new slice/u, answer);
      assert.doesNotMatch(verdict.message, /Cannot read/u, answer);
    }),
  );
});

/** @type {ReadonlyArray<Readonly<[name: string, environment: Readonly<NodeJS.ProcessEnv>, answer: Error | string, reason: RegExp]>>} */
const unreadable = [
  ["an API error", {}, new Error("HTTP 403"), /HTTP 403/u],
  ["an empty token", { ["GITHUB_TOKEN"]: "" }, bodyOf(growth), /GITHUB_TOKEN/u],
  [
    "no token",
    { ["GITHUB_TOKEN"]: undefined },
    bodyOf(growth),
    /GITHUB_TOKEN/u,
  ],
  [
    "a ref that is not a pull request",
    { ["GITHUB_REF"]: "refs/heads/main" },
    bodyOf(growth),
    /refs\/pull/u,
  ],
  ["no ref", { ["GITHUB_REF"]: undefined }, bodyOf(growth), /refs\/pull/u],
  ["a body that is not a string", {}, '{"body":42}', /body/u],
  ["an answer without a body", {}, "{}", /body/u],
  ["an answer that is not an object", {}, '"<html>"', /body/u],
];

void test("fails closed when the description cannot be read", async () => {
  await Promise.all(
    unreadable.map(async ([name, overrides, answer, reason]) => {
      const { fetchJson } = recordingFetch(answer);
      const verdict = await checkDescriptionTrailers({
        environment: pullRequestEnvironment(overrides),
        fetchJson,
        log: carrying,
      });
      assert.equal(verdict.failed, true, name);
      assert.match(
        verdict.message,
        /Cannot read the pull request description/u,
      );
      assert.match(verdict.message, reason, name);
    }),
  );
});

void test("makes no API call without a pull request number or a token", async () => {
  await Promise.all(
    [{ ["GITHUB_REF"]: "refs/heads/main" }, { ["GITHUB_TOKEN"]: "" }].map(
      async (overrides) => {
        const { fetchJson, requests } = recordingFetch(bodyOf(growth));
        await checkDescriptionTrailers({
          environment: pullRequestEnvironment(overrides),
          fetchJson,
          log: carrying,
        });
        assert.deepEqual(requests, []);
      },
    ),
  );
});

/** A fixture repository removed after the test. @param {import("node:test").TestContext} context */
const fixtureRepository = (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-trailers-")));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  const git = (/** @type {ReadonlyArray<string>} */ arguments_) =>
    runIsolatedGit({ arguments: arguments_, cwd: root });
  return { git, root };
};

void test("reads the messages of the commits since the merge base, not the base's own", (context) => {
  const { git, root } = fixtureRepository(context);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(["add", "--all"]);
  git([
    "commit",
    "--quiet",
    "--message",
    "base\n\nGrowth-Accepted: in the base",
  ]);
  git(["branch", "base"]);
  writeFileSync(join(root, "a.txt"), "b\n");
  git(["add", "--all"]);
  git(["commit", "--quiet", "--message", `feat: first\n\n${growth}`]);
  writeFileSync(join(root, "a.txt"), "c\n");
  git(["add", "--all"]);
  commitVerbatim(root, `fix: second\n\n${metrics}`);
  const log = commitLog(root, "base");
  assert.deepEqual(missingTrailers(log, "Text."), [growth, metrics]);
  assert.doesNotMatch(log, /in the base/u);
});

void test("prints the paragraph the check expects for a branch of 2 commits and 3 trailers", (context) => {
  const { git, root } = fixtureRepository(context);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(["add", "--all"]);
  git(["commit", "--quiet", "--message", "base"]);
  git(["branch", "base"]);
  const folded =
    "Metrics-Accepted: package.pack.bytes[@maiaos/cli] the pack\n  grows";
  [
    `feat: first\n\n${growth}\n${metrics}`,
    `fix: second\n\n${folded}\n${growth}`,
  ].forEach((message, index) => {
    writeFileSync(join(root, "a.txt"), `${String(index)}\n`);
    git(["add", "--all"]);
    commitVerbatim(root, message);
  });
  const log = commitLog(root, "base");
  const paragraph = trailerParagraph(log);
  assert.deepEqual(paragraph.split("\n"), [
    growth,
    metrics,
    "Metrics-Accepted: package.pack.bytes[@maiaos/cli] the pack grows",
  ]);
  assert.deepEqual(
    missingTrailers(log, `## What\n\nText.\n\n${paragraph}`),
    [],
  );
});

void test("prints nothing for commits without a trailer", () => {
  assert.equal(trailerParagraph(logOf("feat: a\n\nBody.", "fix: b")), "");
});

void test("fails when Git cannot read the commits", (context) => {
  const { root } = fixtureRepository(context);
  assert.throws(() => commitLog(root, "no-such-commit"), /git merge-base/u);
});

const script = fileURLToPath(
  new URL("description-trailers.mjs", import.meta.url),
);
const repository = fileURLToPath(new URL("../..", import.meta.url));

/** @param {ReadonlyArray<string>} arguments_ */
const runScript = (arguments_) =>
  runCommand({
    arguments: [script, ...arguments_],
    command: process.execPath,
    cwd: repository,
    environment: { ["GITHUB_REF"]: undefined, ["GITHUB_TOKEN"]: undefined },
  });

void test("the command line exits 0 for commits without a trailer, with no token", () => {
  const result = runScript(["--base", "HEAD"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /no acceptance trailer/u);
});

void test("the command line prints nothing and exits 0 with --print for commits without a trailer", () => {
  [
    ["--print", "--base", "HEAD"],
    ["--base", "HEAD", "--print"],
  ].forEach((arguments_) => {
    const result = runScript(arguments_);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "", arguments_.join(" "));
  });
});

void test("the command line exits 1 on a missing base, an unknown commit and extra arguments", () => {
  [
    [],
    ["--base"],
    ["--print"],
    ["--base", "--print"],
    ["--print", "--print", "--base", "HEAD"],
    ["--base", "no-such-commit"],
    ["--print", "--base", "no-such-commit"],
    ["--base", "HEAD", "more"],
  ].forEach((arguments_) => {
    const result = runScript(arguments_);
    assert.equal(result.status, 1, arguments_.join(" "));
    assert.notEqual(result.stderr, "");
  });
});
