import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";

import {
  ACTIONS,
  checkHeadlessSurface,
  checkSurface,
  formatTable,
  GAP_COUNT,
  GAPS,
  leavesOf,
  measureSurface,
  parseGaps,
  parseSurfaceRows,
} from "./headless-surface.mjs";

/**
 * @typedef {import("./headless-surface.mjs").Action} Action
 * @typedef {import("./headless-surface.mjs").Gap} Gap
 */

const SCRIPT = "scripts/quality/cli/headless-surface.mjs";

/** A fragment of the tree with one row per line. @param {ReadonlyArray<string>} rows */
const fragment = (rows) =>
  ["export const TREE = {", "  leaves: [", ...rows, "  ],", "};"].join("\n");

/** @param {ReadonlyArray<string>} rows */
const leavesIn = (rows) => {
  const parsed = parseSurfaceRows("tree.ts", fragment(rows));
  assert.deepEqual(parsed.findings, []);
  return leavesOf(parsed.rows);
};

/**
 * @param {ReadonlyArray<Action>} actions @param {ReadonlyArray<string>} rows
 * @param {ReadonlyArray<unknown>} [entries]
 */
const findings = (actions, rows, entries = []) =>
  checkSurface({
    actions,
    count: entries.length,
    entries,
    leaves: leavesIn(rows),
  }).findings;

/** @type {Action} */
const LIST = { action: "config list", leaf: "config list", mutates: false };
/** @type {Action} */
const SET = { action: "config set", leaf: "config set", mutates: true };

const TWO_PHASE_SET =
  '    ["config set <key> <value> [--dry-run | --confirm-stdin | --yes]", 0, "", "Set.", { run }],';

void test("the command tree has the gaps of the list and no other", () => {
  const {
    findings: found,
    gaps,
    leaves,
    measures,
  } = checkHeadlessSurface(repositoryRoot);
  assert.ok(leaves.length > 100, `${String(leaves.length)} leaves read`);
  assert.deepEqual(found, []);
  assert.equal(gaps, GAP_COUNT);
  assert.equal(
    measures.reduce((sum, { lacks }) => sum + lacks.length, 0),
    GAP_COUNT,
  );
});

void test("the check fails when the tree loses any leaf it measures, naming the leaf", () => {
  const { leaves, measures } = checkHeadlessSurface(repositoryRoot);
  const { entries } = parseGaps(
    readFileSync(join(repositoryRoot, GAPS), "utf8"),
  );
  const measured = measures.flatMap(({ leaf }) =>
    leaf === undefined ? [] : [leaf.leaf],
  );
  assert.ok(measured.length > 10, `${String(measured.length)} leaves measured`);
  const silent = measured.filter((name) => {
    const { findings: found } = checkSurface({
      actions: ACTIONS,
      count: GAP_COUNT,
      entries,
      leaves: leaves.filter(({ leaf }) => leaf !== name),
    });
    return !found.some(
      (finding) =>
        finding.includes(": [leaf] ") &&
        (finding.includes(`; add maia ${name}, or name the leaf`) ||
          finding.includes(`: maia ${name} is no longer a leaf`)),
    );
  });
  assert.deepEqual(silent, []);
});

void test("every action names one leaf, or one group with its leaves, and is listed once", () => {
  assert.equal(
    new Set(ACTIONS.map(({ action }) => action)).size,
    ACTIONS.length,
  );
  ACTIONS.forEach(({ action, leaf, matches }) => {
    assert.match(leaf, /^[a-z-]+(?: [a-z-]+)*(?: \*)?$/u, action);
    assert.equal(matches !== undefined, leaf.endsWith(" *"), action);
  });
});

/** @type {Action} */
const PLAN = {
  action: "integration plan",
  leaf: "integration plan *",
  matches: ["integration plan one", "integration plan two"],
  mutates: false,
};

void test("a group fails on a leaf the tree lost and on one its matches lack", () => {
  const one = '    ["integration plan one", 1, "", "Plan.", { run }],';
  const two = '    ["integration plan two", 1, "", "Plan.", { run }],';
  assert.deepEqual(findings([PLAN], [one, two]), []);
  assert.deepEqual(findings([PLAN], [one]), [
    `${SCRIPT}: [leaf] integration plan: maia integration plan two is no longer a leaf of the command tree, so the action needs a screen or a file edit there; restore the leaf, or remove it from the action's "matches" in ACTIONS`,
  ]);
  assert.deepEqual(
    findings(
      [PLAN],
      [one, two, '    ["integration plan three", 1, "", "Plan.", { run }],'],
    ),
    [
      'tree.ts:5: [matches] maia integration plan three (integration plan): the action measures every leaf under maia integration plan and its "matches" in ACTIONS lack this one; add it there, so the check fails if the tree loses it',
    ],
  );
  assert.deepEqual(
    formatTable(measureSurface([PLAN], leavesIn([one]))).slice(2, 4),
    [
      "| integration plan | `maia integration plan one` | candidate | yes | n/a | n/a | n/a |",
      "| integration plan | missing (`maia integration plan two`) | n/a | n/a | n/a | n/a | n/a |",
    ],
  );
});

void test("a planted setup leaf without --json fails naming it", () => {
  assert.deepEqual(
    findings(
      [LIST],
      ['    ["config list", 0, "", "List.", { json: false, run }],'],
    ),
    [
      'tree.ts:3: [--json] maia config list (config list): the tree marks the leaf "json: false", so an agent cannot read its output; print one JSON result under --json and remove the mark',
    ],
  );
  assert.deepEqual(
    findings([LIST], ['    ["config list", 0, "", "List.", { run }],']),
    [],
  );
});

void test("a planted mutating leaf without --dry-run fails naming it", () => {
  assert.deepEqual(
    findings(
      [SET],
      [
        '    ["config set <key> <value> [--confirm-stdin | --yes]", 0, "", "Set.", { run }],',
      ],
    ),
    [
      "tree.ts:3: [--dry-run] maia config set (config set): a leaf that mutates previews first; add --dry-run to its usage and read it with readTwoPhaseMode, so it prints the plan and writes nothing",
    ],
  );
  assert.deepEqual(findings([SET], [TWO_PHASE_SET]), []);
});

void test("a mutating leaf without --yes or a digest confirmation fails naming each", () => {
  const found = findings(
    [SET],
    ['    ["config set <key> <value> [--dry-run]", 0, "", "Set.", { run }],'],
  );
  assert.equal(found.length, 2);
  assert.match(
    found[0] ?? "",
    /^tree\.ts:3: \[--confirm-stdin\] maia config set \(config set\): .*add --confirm-stdin to its usage and read it with readTwoPhaseMode/u,
  );
  assert.match(
    found[1] ?? "",
    /^tree\.ts:3: \[--yes\] maia config set \(config set\): .*add --yes to its usage/u,
  );
});

void test("a leaf that only reads needs no confirmation flag", () => {
  assert.deepEqual(
    findings(
      [LIST],
      ['    ["config list [--limit <1..100>]", 1, "", "List.", { run }],'],
    ),
    [],
  );
});

void test("an action that no leaf does fails, and its entry in the list excuses it", () => {
  assert.deepEqual(findings([LIST], [TWO_PHASE_SET]), [
    `${SCRIPT}: [leaf] config list: no leaf of the command tree does it, so it needs a screen or a file edit; add maia config list, or name the leaf that does it in ACTIONS`,
  ]);
  assert.deepEqual(
    findings(
      [LIST],
      [TWO_PHASE_SET],
      [{ action: "config list", lacks: "leaf" }],
    ),
    [],
  );
});

void test("a stale entry of the list fails", () => {
  assert.deepEqual(
    findings(
      [SET],
      [TWO_PHASE_SET],
      [{ action: "config set", lacks: "--dry-run", leaf: "config set" }],
    ),
    [
      `${GAPS}: [stale] config set (maia config set) --dry-run: this is not a gap of the command tree, so remove the entry and lower GAP_COUNT in ${SCRIPT}; the list only shrinks`,
    ],
  );
  assert.deepEqual(
    findings([SET], [TWO_PHASE_SET], [{ action: "config set", lacks: "leaf" }]),
    [
      `${GAPS}: [stale] config set leaf: this is not a gap of the command tree, so remove the entry and lower GAP_COUNT in ${SCRIPT}; the list only shrinks`,
    ],
  );
  assert.match(
    findings([SET], [TWO_PHASE_SET], [{ action: "gone", lacks: "leaf" }])[0] ??
      "",
    /\[stale\] gone leaf: this is not a gap/u,
  );
});

void test("an entry excuses one gap, once, and holds known keys alone", () => {
  /** @type {Gap} */
  const entry = { action: "config list", lacks: "leaf" };
  assert.deepEqual(findings([LIST], [TWO_PHASE_SET], [entry, entry]), [
    `${GAPS}: [gaps] config list leaf: it repeats an earlier entry`,
  ]);
  const malformed = `${GAPS}: [gaps] entry 1: it holds "action" and "lacks", and "leaf" when a leaf does the action, each with text`;
  [
    "config list",
    { action: "config list" },
    { action: "config list", lacks: "" },
    { action: "config list", lacks: "leaf", reason: "later" },
  ].forEach((bad) => {
    assert.deepEqual(findings([LIST], [TWO_PHASE_SET], [bad])[0], malformed);
  });
});

/** The findings of a list of one entry recorded as `count` long. @param {number} count */
const counted = (count) =>
  checkSurface({
    actions: [LIST],
    count,
    entries: [{ action: "config list", lacks: "leaf" }],
    leaves: [],
  }).findings;

void test("the list has the recorded length", () => {
  assert.deepEqual(counted(1), []);
  assert.deepEqual(counted(0), [
    `${GAPS}: [count] the list holds 1 gaps, more than the 0 it did; close the gap instead, or raise GAP_COUNT in ${SCRIPT} and say why`,
  ]);
  assert.deepEqual(counted(2), [
    `${GAPS}: [count] the list holds 1 gaps, fewer than the 2 it did; lower GAP_COUNT in ${SCRIPT} to 1, so the list cannot grow back`,
  ]);
});

void test("a list that is not readable fails", () => {
  assert.deepEqual(
    parseGaps("{").problem,
    `${GAPS}: [gaps] it holds invalid JSON`,
  );
  assert.deepEqual(
    parseGaps('{"entries":[]}').problem,
    `${GAPS}: [gaps] it holds no "gaps" list`,
  );
  assert.deepEqual(parseGaps('{"gaps":[]}'), { entries: [] });
});

/** @type {Action} */
const FROM_FILE = {
  action: "setup from a file",
  leaf: "setup",
  mutates: true,
  options: ["--config"],
};

void test("an action reads the option its leaf needs for it", () => {
  assert.deepEqual(
    findings(
      [FROM_FILE],
      [
        '    ["setup [--dry-run | --confirm-stdin | --yes]", 1, "", "Set up.", { kind: "two-phase", run }],',
      ],
    ),
    [
      "tree.ts:3: [leaf] setup from a file: maia setup does not take --config; add it to the leaf's usage, or name the leaf that does it in ACTIONS",
    ],
  );
  assert.deepEqual(
    findings(
      [FROM_FILE],
      [
        '    ["setup [--config <path>] [--dry-run | --confirm-stdin | --yes]", 1, "", "Set up.", { kind: "two-phase", run }],',
      ],
    ),
    [],
  );
});

void test("an action reads a group's leaves and its own confirmation", () => {
  /** @type {Action} */
  const apply = {
    action: "integration apply",
    confirmation: "--plan",
    leaf: "integration apply *",
    matches: ["integration apply one", "integration apply two"],
    mutates: true,
  };
  const rows = [
    '    ["integration apply one --plan <plan-id> [--dry-run | --yes]", 1, "", "Apply.", { run }],',
    '    ["integration apply two [--dry-run | --yes]", 1, "", "Apply.", { run }],',
    '    ["integration applying [--dry-run | --yes]", 1, "", "Other.", { run }],',
  ];
  assert.deepEqual(
    measureSurface([apply], leavesIn(rows)).map(({ lacks, leaf }) => [
      leaf?.leaf,
      lacks,
    ]),
    [
      ["integration apply one", []],
      ["integration apply two", ["--plan"]],
    ],
  );
  assert.match(
    findings([apply], rows)[0] ?? "",
    /^tree\.ts:4: \[--plan\] maia integration apply two \(integration apply\): .*add --plan to its usage, so an agent shows a person the preview first$/u,
  );
});

void test("a leaf of several usages reads the options of each, the mark of the first, and is implemented when one usage is", () => {
  assert.deepEqual(
    leavesIn([
      '    ["thing set <name> [--dry-run | --yes]", 1, "", "Set.", { kind: "two-phase", run }],',
      "    [`thing set --confirm-stdin`, 0, [], 'Confirm.', { json: false, run }],",
      '    ["thing show <id|other:<id>> [--text <the --ghost text>]", 1, "thing.show", "Show.", { run }],',
      '    ["thing show --all", 1, "thing.show", "Show all.", { run }],',
    ]),
    [
      {
        json: true,
        leaf: "thing set",
        options: ["--confirm-stdin", "--dry-run", "--yes"],
        status: "implemented",
        where: "tree.ts:3",
      },
      {
        json: true,
        leaf: "thing show",
        options: ["--all", "--text"],
        status: "candidate",
        where: "tree.ts:5",
      },
    ],
  );
});

void test("a candidate leaf counts as present and is no gap", () => {
  const candidate =
    '    ["config set <key> <value> [--dry-run | --confirm-stdin | --yes]", 1, "", "Set.", { run }],';
  assert.deepEqual(findings([SET], [candidate]), []);
  assert.deepEqual(
    measureSurface([SET], leavesIn([candidate])).map(({ lacks, leaf }) => [
      leaf?.status,
      lacks,
    ]),
    [["candidate", []]],
  );
});

void test("a row whose mark the check cannot read fails", () => {
  const unreadable =
    'the row\'s last element is not an object of plain properties with a literal "json: false"; write it so';
  [
    "{ ...shared, run }",
    "extra",
    "{ json: !quiet, run }",
    "{ json, run }",
    "{ [mark]: false, run }",
  ].forEach((extra) => {
    assert.deepEqual(
      parseSurfaceRows(
        "tree.ts",
        fragment([`    ["thing show", 0, "", "Show.", ${extra}],`]),
      ),
      {
        findings: [`tree.ts:3: [unreadable] maia thing show: ${unreadable}`],
        rows: [],
      },
    );
  });
  assert.match(
    parseSurfaceRows(
      "tree.ts",
      fragment(['["thing show", 0, "", "Show.", { run }],']),
    ).findings[0] ?? "",
    /^tree\.ts: \[unreadable\] the check reads 1 leaf rows where the grammar lint reads 0/u,
  );
});

/** @type {ReadonlyArray<Action>} */
const TABLE_ACTIONS = [
  SET,
  { action: "config get", leaf: "config get", mutates: false },
  LIST,
  FROM_FILE,
  { action: "setup", leaf: "setup", mutates: true },
];

void test("the table states each measure and the count of gaps", () => {
  const leaves = leavesIn([
    TWO_PHASE_SET,
    '    ["config get <key>", 0, "", "Get.", { json: false, run }],',
    '    ["setup [--dry-run | --confirm-stdin]", 1, "", "Set up.", { run }],',
  ]);
  assert.deepEqual(formatTable(measureSurface(TABLE_ACTIONS, leaves)), [
    "| Action | Leaf today | Status | `--json` | `--dry-run` | `--yes` | Digest apply |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    "| config set | `maia config set` | implemented | yes | yes | yes | `--confirm-stdin` |",
    "| config get | `maia config get` | implemented | no | n/a | n/a | n/a |",
    "| config list | missing | n/a | n/a | n/a | n/a | n/a |",
    "| setup from a file | missing (`maia setup` without `--config`) | n/a | n/a | n/a | n/a | n/a |",
    "| setup | `maia setup` | candidate | yes | yes | no | `--confirm-stdin` |",
    "",
    "Gaps: 4. Release-disabled candidates: 1 of 3 leaves measured.",
  ]);
});
