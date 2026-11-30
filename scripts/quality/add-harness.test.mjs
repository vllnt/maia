import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import { checkAddHarness, GAPS } from "./add-harness.mjs";

/** File changes: a path and its new text, or `undefined` to remove the file. */
/** @typedef {ReadonlyArray<readonly [string, string | undefined]>} Changes */

const policy = "packages/protocol/src/executor/policy.ts";
const spawnPolicy = "packages/protocol/src/session/policy.ts";
const scenarios = "services/node/src/harness/replay/testing/scenarios.ts";
const testExecutor = "services/node/src/testing/echo-executor.ts";
const adapter = "services/node/src/harness/alpha/executor.ts";
const fixtures = "services/node/src/harness/replay/fixtures";
const roadmap = "ROADMAP.md";

/** The one gap of the passing tree: a spawn harness has no adapter folder. */
const spawnGap = {
  closedBy: "H5",
  executor: "beta-agent",
  point: "adapter",
  reason: "it runs through session.spawn, so no adapter folder registers it",
};

/** @param {...unknown} gaps */
const gapsFile = (...gaps) => JSON.stringify({ gaps });

/**
 * The passing tree: a native executor with all four points, a spawn harness
 * with its one listed gap, and the test executor with its fixtures.
 * @type {Changes}
 */
const validTree = [
  [
    policy,
    'export const EXECUTOR_IDS = {\n  alpha: "alpha-cli",\n  beta: "beta-agent",\n} as const;\n',
  ],
  [
    spawnPolicy,
    "export const SESSION_SPAWN_HARNESSES = [\n  EXECUTOR_IDS.beta,\n] as const;\n",
  ],
  [
    adapter,
    'export const registration = {\n  capabilities: declareCapabilities({ turnStart: true }),\n  id: "alpha-cli",\n};\n',
  ],
  [
    scenarios,
    'export const SCENARIOS = [\n  {\n    name: "simple",\n    needs: [],\n  },\n  {\n    name: "steer",\n    needs: [],\n  },\n];\n',
  ],
  [testExecutor, 'export const ECHO_EXECUTOR_ID = "test-echo";\n'],
  ...["alpha-cli", "beta-agent", "test-echo"].flatMap((id) =>
    ["simple", "steer"].map(
      (name) =>
        /** @type {const} */ ([`${fixtures}/${id}/${name}.jsonl`, "{}\n"]),
    ),
  ),
  ["docs/executors/alpha-cli.mdx", "A page.\n"],
  ["docs/executors/beta-agent.mdx", "A page.\n"],
  [roadmap, "| ID | Slice |\n|---|---|\n| H3 | Replay |\n| H5 | Pi |\n"],
  [GAPS, gapsFile(spawnGap)],
];

/** @param {Changes} changes @param {(root: string) => unknown} run */
const inTree = (changes, run) => {
  const root = mkdtempSync(join(tmpdir(), "add-harness-"));
  try {
    new Map([...validTree, ...changes]).forEach((content, path) => {
      if (content === undefined) return;
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    });
    return run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {Changes} [changes] */
const check = (changes = []) =>
  /** @type {import("./add-harness.mjs").Result} */ (
    inTree(changes, (root) => checkAddHarness({ root }))
  );

/** @param {string} path @returns {Changes} */
const without = (path) => [[path, undefined]];

/** `<point> <executor>` of each finding, so a case names what it breaks. @param {ReadonlyArray<string>} findings */
const named = (findings) =>
  findings.map((finding) =>
    /\[(\w+)\] ([\w-]+)/u.exec(finding)?.slice(1).join(" "),
  );

void test("a tree that holds every point has no finding", () => {
  const { executors, findings, notices, points } = check();
  assert.deepEqual(findings, []);
  assert.equal(executors, 3);
  assert.equal(points, 9);
  assert.deepEqual(notices, [
    `Known gap: beta-agent adapter, closed by H5: ${spawnGap.reason}.`,
  ]);
});

void test("the repository holds every point of every registered executor", () => {
  const { executors, findings, notices } = checkAddHarness({
    root: repositoryRoot,
  });
  assert.deepEqual(findings, []);
  assert.ok(executors >= 5, `${String(executors)} executors read`);
  assert.deepEqual(notices, [], "no known gap is left to print");
});

/** A case name, the changes, and the points they break as `<point> <executor>`. @type {ReadonlyArray<readonly [string, Changes, ReadonlyArray<string>]>} */
const missingPoints = [
  [
    "an adapter folder",
    without(adapter),
    ["adapter alpha-cli", "registry alpha-cli"],
  ],
  [
    "a registry entry in EXECUTOR_IDS",
    [
      [
        policy,
        'export const EXECUTOR_IDS = {\n  beta: "beta-agent",\n} as const;\n',
      ],
    ],
    ["registry alpha-cli"],
  ],
  [
    "a registry entry in SESSION_SPAWN_HARNESSES",
    [
      [
        spawnPolicy,
        "export const SESSION_SPAWN_HARNESSES = [\n  EXECUTOR_IDS.alpha,\n] as const;\n",
      ],
    ],
    ["registry beta-agent"],
  ],
  [
    "one replay fixture",
    without(`${fixtures}/alpha-cli/steer.jsonl`),
    ["fixtures alpha-cli"],
  ],
  [
    "one replay fixture of the test executor",
    without(`${fixtures}/test-echo/simple.jsonl`),
    ["fixtures test-echo"],
  ],
  [
    "the docs page",
    without("docs/executors/alpha-cli.mdx"),
    ["docs alpha-cli"],
  ],
  [
    "an executor in the registry with no registration",
    [
      [
        policy,
        'export const EXECUTOR_IDS = {\n  alpha: "alpha-cli",\n  beta: "beta-agent",\n  gamma: "gamma-cli",\n} as const;\n',
      ],
    ],
    [
      "adapter gamma-cli",
      "registry gamma-cli",
      "fixtures gamma-cli",
      "docs gamma-cli",
    ],
  ],
];

missingPoints.forEach(([title, changes, expected]) => {
  void test(`a missing ${title} fails naming the executor and the point`, () => {
    assert.deepEqual(named(check(changes).findings), expected);
  });
});

void test("a missing fixture names the scenario and how to record it", () => {
  const [finding] = check([
    ...without(`${fixtures}/alpha-cli/steer.jsonl`),
    ...without(`${fixtures}/alpha-cli/simple.jsonl`),
  ]).findings;
  assert.equal(
    finding,
    `${fixtures}/alpha-cli: [fixtures] alpha-cli: no fixture for the simple, steer scenarios; record them with node services/node/scripts/record-harness-fixtures.mjs alpha-cli`,
  );
});

void test("a missing docs page names the page to add", () => {
  assert.deepEqual(check(without("docs/executors/alpha-cli.mdx")).findings, [
    "docs/executors/alpha-cli.mdx: [docs] alpha-cli: it has no docs page; add docs/executors/alpha-cli.mdx and list it in docs/nav.json",
  ]);
});

void test("a source the check cannot parse fails instead of passing on nothing", () => {
  [policy, spawnPolicy, scenarios, testExecutor, roadmap].forEach((path) => {
    const unreadable = check([
      [path, "nothing to read here\n"],
    ]).findings.filter((finding) => finding.includes("[unreadable]"));
    assert.equal(unreadable.length, 1, path);
    assert.ok(unreadable[0]?.startsWith(`${path}: [unreadable] cannot read`));
  });
});

void test("a known gap excuses its point and prints, and no other point", () => {
  const changes = [
    ...without(`${fixtures}/alpha-cli/steer.jsonl`),
    ...without(`${fixtures}/alpha-cli/simple.jsonl`),
    ...without("docs/executors/alpha-cli.mdx"),
    [
      GAPS,
      gapsFile(spawnGap, {
        closedBy: "H3",
        executor: "alpha-cli",
        point: "fixtures",
        reason: "its recording lands later",
      }),
    ],
  ];
  const { findings, notices } = check(/** @type {Changes} */ (changes));
  assert.deepEqual(named(findings), ["docs alpha-cli"]);
  assert.deepEqual(notices, [
    `Known gap: beta-agent adapter, closed by H5: ${spawnGap.reason}.`,
    "Known gap: alpha-cli fixtures, closed by H3: its recording lands later.",
  ]);
});

void test("an entry whose point now exists fails, so the list only shrinks", () => {
  assert.deepEqual(
    check([
      [
        "services/node/src/harness/beta/executor.ts",
        'export const registration = {\n  capabilities: declareCapabilities({ turnStart: true }),\n  id: "beta-agent",\n};\n',
      ],
    ]).findings,
    [
      `${GAPS}: [gaps] beta-agent adapter: the point exists, so remove this entry; the list only shrinks`,
    ],
  );
  assert.deepEqual(
    check([
      [
        GAPS,
        gapsFile(spawnGap, {
          closedBy: "H3",
          executor: "alpha-cli",
          point: "fixtures",
          reason: "recorded since",
        }),
      ],
    ]).findings,
    [
      `${GAPS}: [gaps] alpha-cli fixtures: the point exists, so remove this entry; the list only shrinks`,
    ],
  );
});

/** A fixtures gap of the native executor that excuses the scenarios it names alone. @param {unknown} scenarioNames */
const narrowed = (scenarioNames) => ({
  closedBy: "H3",
  executor: "alpha-cli",
  point: "fixtures",
  reason: "its recording lands later",
  scenarios: scenarioNames,
});

void test("a gap that names its scenarios excuses those and no other fixture", () => {
  const data = /** @type {Changes} */ ([
    [GAPS, gapsFile(spawnGap, narrowed(["steer"]))],
  ]);
  const { findings, notices } = check([
    ...without(`${fixtures}/alpha-cli/steer.jsonl`),
    ...data,
  ]);
  assert.deepEqual(findings, []);
  assert.equal(
    notices[1],
    "Known gap: alpha-cli fixtures (steer), closed by H3: its recording lands later.",
  );
  assert.deepEqual(
    check([
      ...without(`${fixtures}/alpha-cli/steer.jsonl`),
      ...without(`${fixtures}/alpha-cli/simple.jsonl`),
      ...data,
    ]).findings,
    [
      `${fixtures}/alpha-cli: [fixtures] alpha-cli: no fixture for the simple scenario; record them with node services/node/scripts/record-harness-fixtures.mjs alpha-cli`,
    ],
  );
});

/** A case name, the scenarios an entry names with the steer fixture absent, and why the entry fails. @type {ReadonlyArray<readonly [string, unknown, string]>} */
const badScenarios = [
  [
    "a scenario whose fixture exists",
    ["simple", "steer"],
    "a fixture exists for simple, so remove that name from its scenarios; the list only shrinks",
  ],
  [
    "a name that is no scenario",
    ["steer", "dance"],
    "no scenario has the name dance",
  ],
  ["no name", [], "its scenarios must be a list of scenario names"],
  [
    "a value that is no list",
    "steer",
    "its scenarios must be a list of scenario names",
  ],
];

badScenarios.forEach(([title, scenarioNames, why]) => {
  void test(`a gap whose scenarios hold ${title} fails`, () => {
    const { findings } = check([
      ...without(`${fixtures}/alpha-cli/steer.jsonl`),
      [GAPS, gapsFile(spawnGap, narrowed(scenarioNames))],
    ]);
    assert.equal(findings[0], `${GAPS}: [gaps] alpha-cli fixtures: ${why}`);
    assert.deepEqual(named(findings.slice(1)), ["fixtures alpha-cli"]);
  });
});

void test("a gap that misspells its scenarios key fails, and excuses no fixture", () => {
  const { scenarios, ...rest } = narrowed(["steer"]);
  const { findings } = check([
    ...without(`${fixtures}/alpha-cli/steer.jsonl`),
    [GAPS, gapsFile(spawnGap, { ...rest, scenario: scenarios })],
  ]);
  assert.equal(
    findings[0],
    `${GAPS}: [gaps] alpha-cli fixtures: it holds the unknown key scenario; an entry holds executor, point, closedBy, reason, scenarios`,
  );
  assert.deepEqual(named(findings.slice(1)), ["fixtures alpha-cli"]);
});

void test("a gap of another point that names scenarios fails", () => {
  assert.deepEqual(
    check([[GAPS, gapsFile({ ...spawnGap, scenarios: ["steer"] })]])
      .findings[0],
    `${GAPS}: [gaps] beta-agent adapter: only a fixtures entry names scenarios`,
  );
});

/** A case name, the data file, and the one finding it causes. @type {ReadonlyArray<readonly [string, string, string]>} */
const badGaps = [
  [
    "an executor that has no registration",
    gapsFile(spawnGap, { ...spawnGap, executor: "gamma-cli" }),
    `${GAPS}: [gaps] gamma-cli adapter: it is not a registered executor`,
  ],
  [
    "a point the check does not hold for the executor",
    gapsFile(spawnGap, { ...spawnGap, executor: "test-echo", point: "docs" }),
    `${GAPS}: [gaps] test-echo docs: the check holds no docs point for it`,
  ],
  [
    "an unknown point",
    gapsFile(spawnGap, { ...spawnGap, point: "speed" }),
    `${GAPS}: [gaps] beta-agent speed: the check holds no speed point for it`,
  ],
  [
    "a repeated entry",
    gapsFile(spawnGap, spawnGap),
    `${GAPS}: [gaps] beta-agent adapter: it repeats an earlier entry`,
  ],
  [
    "a row that has no place in the roadmap",
    gapsFile({ ...spawnGap, closedBy: "H99" }),
    `${GAPS}: [gaps] beta-agent adapter: row H99 has no place in ROADMAP.md`,
  ],
  [
    "an entry with no reason",
    gapsFile(spawnGap, { ...spawnGap, reason: "  " }),
    `${GAPS}: [gaps] entry 2: it needs executor, point, closedBy, reason, each with text`,
  ],
  [
    "an entry that is not an object",
    gapsFile(spawnGap, "beta-agent"),
    `${GAPS}: [gaps] entry 2: it needs executor, point, closedBy, reason, each with text`,
  ],
  ["data that is not JSON", "{", `${GAPS}: [gaps] it holds invalid JSON`],
  ["data with no list", "{}", `${GAPS}: [gaps] it holds no "gaps" list`],
];

badGaps.forEach(([title, data, finding]) => {
  void test(`${title} in the known-gaps file fails`, () => {
    assert.ok(
      check([[GAPS, data]]).findings.includes(finding),
      JSON.stringify(check([[GAPS, data]]).findings),
    );
  });
});

void test("a missing known-gaps file fails and leaves the missing point unexcused", () => {
  assert.deepEqual(check(without(GAPS)).findings, [
    `${GAPS}: [gaps] the file is missing`,
    "services/node/src/harness: [adapter] beta-agent: no folder under services/node/src/harness registers it; add the adapter folder, whose registration spells the id (an ACP entry joins this point with H4)",
  ]);
});

/** @param {string} root */
const run = (root) =>
  spawnSync(
    process.execPath,
    [join(repositoryRoot, "scripts/quality/add-harness.mjs"), root],
    { encoding: "utf8" },
  );

void test("the command exits 0 on a passing tree and prints its gaps and totals", () => {
  const result =
    /** @type {import("node:child_process").SpawnSyncReturns<string>} */ (
      inTree([], (root) => run(root))
    );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    `Known gap: beta-agent adapter, closed by H5: ${spawnGap.reason}.\nAdd-a-harness check: 3 executors, 9 points, 0 missing, known gaps: 1.\n`,
  );
});

void test("deleting one fixture makes the command exit 1 naming the executor and the point", () => {
  const result =
    /** @type {import("node:child_process").SpawnSyncReturns<string>} */ (
      inTree(without(`${fixtures}/test-echo/steer.jsonl`), (root) => run(root))
    );
  assert.equal(result.status, 1);
  assert.equal(
    result.stderr,
    `${fixtures}/test-echo: [fixtures] test-echo: no fixture for the steer scenario; record them with node services/node/scripts/record-harness-fixtures.mjs test-echo\n`,
  );
});
