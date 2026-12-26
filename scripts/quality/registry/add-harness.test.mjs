import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";

import { checkAddHarness, GAPS } from "./add-harness.mjs";

/** File changes: a path and its new text, or `undefined` to remove the file. */
/** @typedef {ReadonlyArray<readonly [string, string | undefined]>} Changes */

const policy = "packages/protocol/src/executor/policy.ts";
const scenarios = "services/node/src/harness/replay/testing/scenarios.ts";
const testExecutor = "services/node/src/testing/test-echo/echo-executor.ts";
const adapter = "services/node/src/harness/alpha/executor.ts";
const fixtures = "services/node/src/harness/replay/fixtures";
const acpRegistry = "services/node/src/harness/registry/acp.ts";
const acpAdapter = "services/node/src/harness/acp/executor-runtime.ts";

/** The one gap of the passing tree: the second executor has no docs page yet. */
const betaGap = {
  closedBy: "H5",
  executor: "beta-agent",
  point: "docs",
  reason: "its page lands with its next slice",
};

/** @param {...unknown} gaps */
const gapsFile = (...gaps) => JSON.stringify({ gaps });

/** An adapter folder's registration that spells `id`. @param {string} id */
const registration = (id) =>
  `export const registration = {\n  capabilities: declareCapabilities({ turnStart: true }),\n  id: "${id}",\n};\n`;

/**
 * The passing tree: a native executor with all four points, a second one
 * with its one listed gap, and the test executor with its fixtures.
 * @type {Changes}
 */
const validTree = [
  [
    policy,
    'export const EXECUTOR_IDS = {\n  alpha: "alpha-cli",\n  beta: "beta-agent",\n} as const;\n',
  ],
  [adapter, registration("alpha-cli")],
  ["services/node/src/harness/beta/executor.ts", registration("beta-agent")],
  [
    scenarios,
    'export const SCENARIOS = [\n  {\n    name: "simple",\n    needs: [],\n  },\n  {\n    name: "steer",\n    needs: [],\n  },\n];\n',
  ],
  [testExecutor, 'export const ECHO_EXECUTOR_ID = "test-echo";\n'],
  [acpRegistry, "export const ACP_ENTRIES: readonly AcpEntry[] = [];\n"],
  ...["alpha-cli", "beta-agent", "test-echo"].flatMap((id) =>
    ["simple", "steer"].map(
      (name) =>
        /** @type {const} */ ([`${fixtures}/${id}/${name}.jsonl`, "{}\n"]),
    ),
  ),
  ["docs/executors/alpha-cli.mdx", "A page.\n"],
  [GAPS, gapsFile(betaGap)],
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
    `Known gap: beta-agent docs, closed by H5: ${betaGap.reason}.`,
  ]);
});

void test("the repository holds every point of every registered executor", () => {
  const { executors, findings, notices } = checkAddHarness({
    root: repositoryRoot,
  });
  assert.deepEqual(findings, []);
  assert.ok(executors >= 5, `${String(executors)} executors read`);
  assert.equal(notices.length, 2, "two known gaps are left to print");
  assert.match(
    notices[0] ?? "",
    /^Known gap: antigravity fixtures, closed by H4: /u,
  );
  assert.match(
    notices[1] ?? "",
    /^Known gap: grok-cli fixtures, closed by H4: /u,
  );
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
    `${fixtures}/alpha-cli: [fixtures] alpha-cli: no fixture for the simple, steer scenarios; record them with node services/node/scripts/harness/record-harness-fixtures.mjs alpha-cli`,
  );
});

void test("a missing docs page names the page to add", () => {
  assert.deepEqual(check(without("docs/executors/alpha-cli.mdx")).findings, [
    "docs/executors/alpha-cli.mdx: [docs] alpha-cli: it has no docs page; add docs/executors/alpha-cli.mdx and list it in docs/nav.json",
  ]);
});

void test("a source the check cannot parse fails instead of passing on nothing", () => {
  [policy, scenarios, testExecutor, acpRegistry].forEach((path) => {
    const unreadable = check([
      [path, "nothing to read here\n"],
    ]).findings.filter((finding) => finding.includes("[unreadable]"));
    assert.equal(unreadable.length, 1, path);
    assert.ok(unreadable[0]?.startsWith(`${path}: [unreadable] cannot read`));
  });
});

/** An ACP CLI added as data: its id, its registry entry, the generic adapter, its fixtures and page. @type {Changes} */
const acpEntryTree = [
  [
    policy,
    'export const EXECUTOR_IDS = {\n  alpha: "alpha-cli",\n  beta: "beta-agent",\n  gamma: "gamma-cli",\n} as const;\n',
  ],
  [
    acpRegistry,
    'export const ACP_ENTRIES: readonly AcpEntry[] = [\n  {\n    command: "gamma",\n    id: EXECUTOR_IDS.gamma,\n    serverArguments: ["acp"],\n  },\n];\n',
  ],
  [
    acpAdapter,
    "export const acpCapabilities = (entry) =>\n  declareCapabilities({ turnStart: true });\nexport const acpRegistration = (entry) => ({ id: entry.id });\n",
  ],
  ...["simple", "steer"].map(
    (name) =>
      /** @type {const} */ ([`${fixtures}/gamma-cli/${name}.jsonl`, "{}\n"]),
  ),
  ["docs/executors/gamma-cli.mdx", "A page.\n"],
];

void test("an ACP registry entry holds the adapter point through the generic adapter", () => {
  const { executors, findings } = check(acpEntryTree);
  assert.deepEqual(findings, []);
  assert.equal(executors, 4);
  assert.deepEqual(
    named(check([...acpEntryTree, ...without(acpAdapter)]).findings),
    ["adapter gamma-cli", "registry gamma-cli"],
  );
});

/** The gamma entry in its own executor folder; `listed` makes the registry import it. @param {boolean} listed @returns {Changes} */
const gammaInFolder = (listed) => [
  ...acpEntryTree,
  [
    acpRegistry,
    `${listed ? 'import { GAMMA_ACP_ENTRY } from "../../executors/gamma-cli/index.js";\n' : ""}export const ACP_ENTRIES: readonly AcpEntry[] = [${listed ? "GAMMA_ACP_ENTRY" : ""}];\n`,
  ],
  [
    "services/node/src/executors/gamma-cli/gamma-cli.ts",
    'export const GAMMA_ACP_ENTRY: AcpEntry = {\n  command: "gamma",\n  id: EXECUTOR_IDS.gamma,\n  serverArguments: ["acp"],\n};\n',
  ],
  [
    "services/node/src/executors/gamma-cli/index.ts",
    'export { GAMMA_ACP_ENTRY } from "./gamma-cli.js";\n',
  ],
];

void test("an ACP entry in an executor folder the registry imports holds its points, and an unlisted folder holds none", () => {
  const listed = check(gammaInFolder(true));
  assert.deepEqual(listed.findings, []);
  assert.equal(listed.executors, 4);
  assert.deepEqual(named(check(gammaInFolder(false)).findings), [
    "adapter gamma-cli",
    "registry gamma-cli",
  ]);
});

/** @param {string} literal */
const spelled = (literal) =>
  check([
    ...acpEntryTree,
    [
      acpAdapter,
      `export const acpCapabilities = (entry) =>\n  declareCapabilities({ steer: entry.id === ${literal} });\n`,
    ],
  ]).findings;

void test("a generic ACP adapter that names an entry's id or command fails, so an entry changes no adapter file", () => {
  assert.deepEqual(spelled('"gamma-cli"'), [
    `services/node/src/harness/acp/executor-runtime.ts: [acp] gamma-cli: the generic ACP adapter names it; keep an ACP CLI's facts in its entry, which ${acpRegistry} lists`,
  ]);
  assert.deepEqual(named(spelled('"gamma"')), ["acp gamma"]);
});

void test("a known gap excuses its point and prints, and no other point", () => {
  const changes = [
    ...without(`${fixtures}/alpha-cli/steer.jsonl`),
    ...without(`${fixtures}/alpha-cli/simple.jsonl`),
    ...without("docs/executors/alpha-cli.mdx"),
    [
      GAPS,
      gapsFile(betaGap, {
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
    `Known gap: beta-agent docs, closed by H5: ${betaGap.reason}.`,
    "Known gap: alpha-cli fixtures, closed by H3: its recording lands later.",
  ]);
});

void test("an entry whose point now exists fails, so the list only shrinks", () => {
  assert.deepEqual(
    check([["docs/executors/beta-agent.mdx", "A page.\n"]]).findings,
    [
      `${GAPS}: [gaps] beta-agent docs: the point exists, so remove this entry; the list only shrinks`,
    ],
  );
  assert.deepEqual(
    check([
      [
        GAPS,
        gapsFile(betaGap, {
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
    [GAPS, gapsFile(betaGap, narrowed(["steer"]))],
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
      `${fixtures}/alpha-cli: [fixtures] alpha-cli: no fixture for the simple scenario; record them with node services/node/scripts/harness/record-harness-fixtures.mjs alpha-cli`,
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
      [GAPS, gapsFile(betaGap, narrowed(scenarioNames))],
    ]);
    assert.equal(findings[0], `${GAPS}: [gaps] alpha-cli fixtures: ${why}`);
    assert.deepEqual(named(findings.slice(1)), ["fixtures alpha-cli"]);
  });
});

void test("a gap that misspells its scenarios key fails, and excuses no fixture", () => {
  const { scenarios, ...rest } = narrowed(["steer"]);
  const { findings } = check([
    ...without(`${fixtures}/alpha-cli/steer.jsonl`),
    [GAPS, gapsFile(betaGap, { ...rest, scenario: scenarios })],
  ]);
  assert.equal(
    findings[0],
    `${GAPS}: [gaps] alpha-cli fixtures: it holds the unknown key scenario; an entry holds executor, point, closedBy, reason, scenarios`,
  );
  assert.deepEqual(named(findings.slice(1)), ["fixtures alpha-cli"]);
});

void test("a gap of another point that names scenarios fails", () => {
  assert.deepEqual(
    check([[GAPS, gapsFile({ ...betaGap, scenarios: ["steer"] })]]).findings[0],
    `${GAPS}: [gaps] beta-agent docs: only a fixtures entry names scenarios`,
  );
});

/** A case name, the data file, and the one finding it causes. @type {ReadonlyArray<readonly [string, string, string]>} */
const badGaps = [
  [
    "an executor that has no registration",
    gapsFile(betaGap, { ...betaGap, executor: "gamma-cli" }),
    `${GAPS}: [gaps] gamma-cli docs: it is not a registered executor`,
  ],
  [
    "a point the check does not hold for the executor",
    gapsFile(betaGap, { ...betaGap, executor: "test-echo", point: "docs" }),
    `${GAPS}: [gaps] test-echo docs: the check holds no docs point for it`,
  ],
  [
    "an unknown point",
    gapsFile(betaGap, { ...betaGap, point: "speed" }),
    `${GAPS}: [gaps] beta-agent speed: the check holds no speed point for it`,
  ],
  [
    "a repeated entry",
    gapsFile(betaGap, betaGap),
    `${GAPS}: [gaps] beta-agent docs: it repeats an earlier entry`,
  ],
  [
    "an entry with no reason",
    gapsFile(betaGap, { ...betaGap, reason: "  " }),
    `${GAPS}: [gaps] entry 2: it needs executor, point, closedBy, reason, each with text`,
  ],
  [
    "an entry that is not an object",
    gapsFile(betaGap, "beta-agent"),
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
    "docs/executors/beta-agent.mdx: [docs] beta-agent: it has no docs page; add docs/executors/beta-agent.mdx and list it in docs/nav.json",
  ]);
});

/** @param {string} root */
const run = (root) =>
  spawnSync(
    process.execPath,
    [join(repositoryRoot, "scripts/quality/registry/add-harness.mjs"), root],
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
    `Known gap: beta-agent docs, closed by H5: ${betaGap.reason}.\nAdd-a-harness check: 3 executors, 9 points, 0 missing, known gaps: 1.\n`,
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
    `${fixtures}/test-echo: [fixtures] test-echo: no fixture for the steer scenario; record them with node services/node/scripts/harness/record-harness-fixtures.mjs test-echo\n`,
  );
});
