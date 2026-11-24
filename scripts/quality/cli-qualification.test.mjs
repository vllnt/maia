import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import {
  checkCliQualification,
  checkListCoverage,
  formatQualificationLog,
  HELP_TEST,
  helpTestFindings,
  inspectCliQualification,
  LEAVES_FILE,
  leavesRun,
  MINIMUM_LEAVES,
  parseQualifiedLeaves,
  readCliTests,
  REQUIRED_LEAVES,
} from "./cli-qualification.mjs";

const leaves = new Set([
  "doctor",
  "node pair",
  "node pair list",
  "session start",
  "session turn send",
  "status",
]);

/** A test file runs the CLI through `cli`; the body of each fixture follows. */
const PRELUDE = "const cli = makeTestCli(deps);\n";

/** @param {ReadonlyArray<string>} names */
const listOf = (names) => names.map((leaf) => ({ leaf, usedBy: ["cutover"] }));

/** A live test around a body. @param {string} body */
const live = (body) => `void test("live", async () => {\n${body}\n});`;

/** @param {string} source */
const runsOf = (source) => leavesRun(`${PRELUDE}${source}`, leaves);

/** @param {string} body */
const run = (body) => [...runsOf(live(body))].toSorted();

/** @param {ReadonlyArray<string>} names @param {string} source */
const checkFile = (names, source) =>
  checkCliQualification({
    leaves,
    list: listOf(names),
    tests: [{ path: "apps/cli/src/a.test.ts", runs: runsOf(source) }],
  });

/** @param {ReadonlyArray<string>} names @param {string} body */
const check = (names, body) => checkFile(names, live(body));

/** @param {ReadonlyArray<string>} sources @param {string} leaf @param {(names: ReadonlyArray<string>, source: string) => ReadonlyArray<string>} [checker] */
const assertNoTest = (
  sources,
  leaf,
  checker = (names, body) => check(names, body),
) => {
  sources.forEach((source) => {
    const findings = checker([leaf], source);
    assert.equal(findings.length, 1, source);
    assert.match(
      findings[0] ?? "",
      new RegExp(`\\[no-test\\] maia ${leaf}:`, "u"),
    );
  });
};

/** @template T @param {(root: string) => T} body @returns {T} */
const inTemporaryRepository = (body) => {
  const root = mkdtempSync(join(tmpdir(), "maia-cli-qualification-"));
  try {
    return body(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} root @param {string} path @param {string} content */
const put = (root, path, content) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};

void test("every listed leaf is in the command tree and run by a CLI test", () => {
  const { findings, list } = inspectCliQualification(repositoryRoot);
  assert.deepEqual(findings, []);
  // This test and MINIMUM_LEAVES both state the floor, so lowering it takes two edits.
  assert.ok(list.length >= 46, `${String(list.length)} leaves listed`);
  assert.ok(MINIMUM_LEAVES >= 46);
});

void test("the leaves the roadmap row names are pinned", () => {
  assert.deepEqual(REQUIRED_LEAVES, [
    "session start",
    "session turn send",
    "session history read",
    "session turn queue",
    "session turn interrupt",
    "session resume",
    "session archive",
    "session diff",
  ]);
});

void test("a list that lost a named leaf or fell below the floor fails", () => {
  /** @param {ReadonlyArray<string>} names */
  const padded = (names) =>
    listOf([
      ...names,
      ...Array.from(
        { length: MINIMUM_LEAVES },
        (_, index) => `filler ${String(index)}`,
      ),
    ]);
  assert.deepEqual(checkListCoverage(padded(REQUIRED_LEAVES)), []);
  assert.deepEqual(
    checkListCoverage(
      padded(REQUIRED_LEAVES.filter((leaf) => leaf !== "session archive")),
    ),
    [
      `${LEAVES_FILE}: [required-leaf] maia session archive: the roadmap row of B7 names it, and the list lacks it; add it with what uses it`,
    ],
  );
  const short = checkListCoverage(listOf(REQUIRED_LEAVES));
  assert.equal(short.length, 1);
  assert.match(short[0] ?? "", /\[floor\] the list names 8 leaves/u);
});

void test("a listed leaf that is not in the command tree fails naming it", () => {
  assert.deepEqual(check(["session begin"], 'cli(["session", "begin"])'), [
    `${LEAVES_FILE}: [unknown-leaf] maia session begin: not a leaf of the command tree; spell the new path, or remove the leaf from the list`,
  ]);
});

void test("a listed leaf that no CLI test runs fails naming it", () => {
  assert.deepEqual(
    check(
      ["session start", "session turn send"],
      'cli(["session", "start", "session_1"])',
    ),
    [
      `${LEAVES_FILE}: [no-test] maia session turn send: no CLI test under apps/cli/src runs "session turn send" with its whole path; add one that runs it through the CLI against the scripted Node, or remove the leaf from the list`,
    ],
  );
});

void test("a --help probe, a word in a value and a test of another leaf are not a test of the leaf", () => {
  assertNoTest(
    [
      'cli(["session", "start", "--help"])',
      'cli(["--json",\n  "session",\n  "start",\n  "-h"])',
      'expect({ command: "session start" })',
      'cli(["session", "stop", "session_1"])',
    ],
    "session start",
  );
  // An argument that spells another leaf does not run that leaf.
  assertNoTest(['cli(["session", "start", "status"])'], "status");
});

void test("a call spread over lines, after global options and with a value that is not a literal runs the leaf", () => {
  assert.deepEqual(
    check(
      ["session start"],
      'cli([\n  "--json",\n  "session",\n  "start",\n  "session_1",\n])',
    ),
    [],
  );
  assert.deepEqual(check(["status"], 'cli(["status", "--json"])'), []);
  assert.deepEqual(
    check(
      ["session start"],
      'cli(["--node", edge, "--json", "session", "start"])',
    ),
    [],
  );
  assert.equal(
    check(["status"], 'const state = { status: "status" };').length,
    1,
  );
});

void test("a commented-out call is not a test", () => {
  assertNoTest(
    [
      '// await cli(["session", "start"]);',
      '/* await cli(["session", "start"]); */',
      '/**\n * @example cli(["session", "start"])\n */',
    ],
    "session start",
  );
  // A string that holds // does not hide the call after it.
  assert.deepEqual(
    check(
      ["session start"],
      'const url = "https://example.test";\nawait cli(["session", "start"]); // done',
    ),
    [],
  );
});

void test("a skipped or todo test is not a test", () => {
  const body = 'async () => { await cli(["session", "start"]); }';
  assertNoTest(
    [
      `test.skip("starts", ${body});`,
      `void test.todo("starts", ${body});`,
      `test("starts", { skip: true }, ${body});`,
      `test("starts", { todo: "later" }, ${body});`,
      `describe.skip("session", () => { test("starts", ${body}); });`,
    ],
    "session start",
  );
  assert.deepEqual(
    check(["session start"], `test("starts", { skip: false }, ${body});`),
    [],
  );
});

void test("a list of words that no call passes to the CLI is not a test", () => {
  assertNoTest(
    [
      'const COMMANDS = new Set(["session", "start"]);',
      'const ALL = [["session", "start"]];',
      'assert.deepEqual(argv, ["session", "start"]);',
      'const isStart = (argv) => argv[0] === "session";\nisStart(["session", "start"]);',
      'const ARGV = ["session", "start"] as const;\ncli(["status"]);',
    ],
    "session start",
  );
  assert.deepEqual(
    leavesRun('const OWN_CONTRACT = new Set(["doctor", "mcp"]);', leaves),
    new Set(),
  );
});

void test("a test of a longer or a different leaf is not a test of the leaf", () => {
  assertNoTest(
    [
      'cli(["node", "pair", "list"]);',
      'cli(["--json", "node", "pair", "list", "--help"]);',
    ],
    "node pair",
  );
  assert.deepEqual(run('cli(["node", "pair", "list"]);'), ["node pair list"]);
  // A helper that adds the first word hides the path from the check.
  assertNoTest(
    [
      'const runTurn = (tail) => cli(["session", ...tail]);\nrunTurn(["turn", "send", "session_1"]);',
      'cli(["turn", "send", "session_1"]);',
    ],
    "session turn send",
  );
  assert.deepEqual(
    check(["node pair"], 'cli(["--json", "node", "pair", "--yes"])'),
    [],
  );
});

void test("a constant list, a harness method, a helper and the built executable run the CLI", () => {
  const BIN =
    'const CLI_BIN = fileURLToPath(new URL("../../dist/bin/maia.mjs", import.meta.url));\n';
  [
    'const ARGV = ["session", "start"] as const;\ncli(ARGV);',
    'const REGISTER = ["session", "start"] as const;\ncli([...REGISTER, "--yes"]);',
    'const harness = { run: (argv) => cli(argv) };\nharness.run(["session", "start"]);',
    'const start = (id) => cli(["session", "start", id]);',
    'makeTestCli(deps)(["session", "start"], "0.0.0", io);',
    `${BIN}spawnSync(process.execPath, [CLI_BIN, "session", "start"]);`,
  ].forEach((body) => {
    assert.deepEqual(run(body), ["session start"], body);
  });
  assert.deepEqual(run(`${BIN}spawnSync("git", ["session", "start"]);`), []);
});

void test("a call that no live test reaches is not a test", () => {
  const start = 'const start = (id) => cli(["session", "start", id]);\n';
  assertNoTest(
    [
      'await cli(["session", "start"]);',
      start,
      `${start}test.skip("starts", async () => { await start("s1"); });`,
      `${start}await start("s1");`,
      `${start}test("other", async () => { await cli(["status"]); });`,
    ],
    "session start",
    (names, source) => checkFile(names, source),
  );
  assert.deepEqual(
    checkFile(
      ["session start"],
      `${start}test("starts", async () => { await start("s1"); });`,
    ),
    [],
  );
});

void test("a malformed or repeated list fails", () => {
  [
    "not json",
    "{}",
    '{"leaves":[{"leaf":"status"}]}',
    '{"leaves":[{"leaf":"status","usedBy":[]}]}',
  ].forEach((text) => {
    const { findings } = parseQualifiedLeaves(text);
    assert.equal(findings.length, 1, text);
    assert.match(findings[0] ?? "", /\[malformed\]/u);
  });
  assert.deepEqual(
    parseQualifiedLeaves('{"leaves":[{"leaf":"status","usedBy":["B6"]}]}'),
    { findings: [], list: [{ leaf: "status", usedBy: ["B6"] }] },
  );
  assert.deepEqual(check(["status", "status"], 'cli(["status"])'), [
    `${LEAVES_FILE}: [duplicate] maia status: listed twice; list each leaf once`,
  ]);
});

void test("every test file under apps/cli/src is read with the leaves it runs", () => {
  inTemporaryRepository((root) => {
    const body =
      'const cli = makeTestCli(deps);\nvoid test("x", () => { cli(["status"]); });';
    put(root, "apps/cli/src/a/run.test.ts", body);
    put(root, "apps/cli/src/b/help.test.ts", "createNodeHelp(node);");
    put(root, "apps/cli/src/a/run.ts", body);
    put(root, "apps/cli/node_modules/x/run.test.ts", body);
    assert.deepEqual(
      readCliTests(root, new Set(["status"]))
        .map(({ path, runs }) => [path, [...runs]])
        .toSorted(),
      [
        ["apps/cli/src/a/run.test.ts", ["status"]],
        ["apps/cli/src/b/help.test.ts", []],
      ],
    );
  });
});

const HELP_SOURCE = `const LEAVES = readFileSync(new URL("../../qualified-leaves.json", import.meta.url), "utf8");
const helpResult = (argv) => runTestCli(argv, "0.0.0", io);
`;
const HELP_CALLS = `async () => {
  await helpResult(["help", "--json"]);
  await helpResult([...leaf.split(" "), "--help", "--json"]);
}`;

/** The findings for a help test with this content, or for none. @param {string} [content] */
const helpFindings = (content) =>
  inTemporaryRepository((root) => {
    if (content !== undefined) put(root, HELP_TEST, content);
    return helpTestFindings(root);
  });

void test("the help half must exist, read the list and run both help calls", () => {
  assert.equal(helpFindings().length, 1);
  assert.match(
    helpFindings("void test('help', () => {});").join("\n"),
    /\[help-test\]/u,
  );
  assert.deepEqual(
    helpFindings(`${HELP_SOURCE}void test("help", ${HELP_CALLS});`),
    [],
  );
  // Mentioning the list file in a comment is not reading it.
  assert.equal(
    helpFindings('// qualified-leaves.json\nvoid test("help", () => {});')
      .length,
    1,
  );
  // The list without the help calls, or one call without the other.
  assert.match(
    helpFindings(`${HELP_SOURCE}void test("help", () => {});`).join("\n"),
    /no longer runs a leaf's --help --json or runs help --json/u,
  );
  assert.match(
    helpFindings(
      `${HELP_SOURCE}void test("help", async () => { await helpResult(["help", "--json"]); });`,
    ).join("\n"),
    /no longer runs a leaf's --help --json;/u,
  );
});

void test("help calls in a comment or in a skipped test do not run", () => {
  [
    `/* void test("help", ${HELP_CALLS}); */`,
    `void test.skip("help", ${HELP_CALLS});`,
    `void test("help", { skip: true }, ${HELP_CALLS});`,
  ].forEach((test_) => {
    assert.equal(helpFindings(`${HELP_SOURCE}${test_}`).length, 1, test_);
  });
});

void test("the log names the commit, what uses each leaf and its tests", () => {
  assert.equal(
    formatQualificationLog(
      "abc123",
      [{ leaf: "session start", usedBy: ["B6", "cutover"] }],
      [
        {
          path: "apps/cli/src/session/commands.test.ts",
          runs: new Set(["session start"]),
        },
        { path: "apps/cli/src/other.test.ts", runs: new Set(["status"]) },
      ],
    ),
    `B7 CLI qualification log at abc123: 1 leaves; help is compared by ${HELP_TEST}\nmaia session start (B6, cutover): session/commands.test.ts`,
  );
});
