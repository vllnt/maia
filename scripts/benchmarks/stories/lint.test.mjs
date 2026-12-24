import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { stringify } from "yaml";

import { FAULTS, lintStories } from "./lint.mjs";

const storyBase = {
  budgets: { interventions: 0, wallSeconds: 60 },
  id: "install",
  intent: "Put the tool on a clean machine and confirm it runs.",
  setup: [{ host: "a clean machine with network access" }],
  tags: ["onboarding"],
  title: "Install",
  verifier: "verifiers/install.mjs",
};

/** @param {Record<string, unknown>} [overrides] a story that passes, with fields replaced; an undefined value removes the field */
const story = (overrides = {}) => ({ ...storyBase, ...overrides });

/**
 * Lints a folder of stories: each entry is a file name and its content (an
 * object, or YAML text); `verifiers` names the verifier files that exist.
 * @param {ReadonlyArray<readonly [string, Record<string, unknown> | string]>} files
 * @param {ReadonlyArray<string>} verifiers
 */
const lint = (files, verifiers = ["install"]) => {
  const root = mkdtempSync(join(tmpdir(), "maia-story-lint-"));
  try {
    mkdirSync(join(root, "verifiers"));
    mkdirSync(join(root, "kpis"));
    mkdirSync(join(root, "cases"));
    verifiers.forEach((id) => {
      writeFileSync(join(root, "verifiers", `${id}.mjs`), "");
    });
    files.forEach(([name, content]) => {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(
        join(root, name),
        typeof content === "string" ? content : stringify(content),
      );
    });
    return lintStories(root, root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

const without = (/** @type {string} */ id) =>
  story({ id: undefined, verifier: `verifiers/${id}.mjs` });

void test("a complete story passes", () => {
  assert.deepEqual(lint([["install.yaml", story()]]), {
    count: 1,
    findings: [],
  });
});

void test("a story without a verifier fails naming the file and field", () => {
  assert.deepEqual(
    lint([["install.yaml", story({ verifier: undefined })]]).findings,
    ["install.yaml: verifier: missing"],
  );
  assert.deepEqual(lint([["install.yaml", story()]], []).findings, [
    "install.yaml: verifier: verifiers/install.mjs does not exist",
  ]);
  assert.deepEqual(
    lint([["install.yaml", story({ verifier: "../install.mjs" })]]).findings,
    ["install.yaml: verifier: must be verifiers/install.mjs"],
  );
});

void test("a missing budget fails naming it", () => {
  assert.deepEqual(
    lint([["install.yaml", story({ budgets: { interventions: 0 } })]]).findings,
    ["install.yaml: budgets.wallSeconds: missing"],
  );
  assert.deepEqual(
    lint([["install.yaml", story({ budgets: undefined })]]).findings,
    ["install.yaml: budgets: missing"],
  );
  assert.deepEqual(
    lint([
      [
        "install.yaml",
        story({ budgets: { interventions: 0, wallSeconds: "fast" } }),
      ],
    ]).findings,
    ["install.yaml: budgets.wallSeconds: needs a number, 0 or more"],
  );
});

void test("a duplicate id fails naming the first file", () => {
  assert.deepEqual(
    lint(
      [
        ["first.yaml", story({ id: "first", verifier: "verifiers/first.mjs" })],
        [
          "second.yaml",
          story({ id: "first", verifier: "verifiers/second.mjs" }),
        ],
      ],
      ["first", "second"],
    ).findings,
    [
      "second.yaml: id: must equal the file name second",
      "second.yaml: id: duplicate of first.yaml",
    ],
  );
});

void test("stories without an id are not duplicates of each other", () => {
  assert.deepEqual(
    lint(
      [
        ["a.yaml", without("a")],
        ["b.yaml", without("b")],
      ],
      ["a", "b"],
    ).findings,
    [
      "a.yaml: id: must equal the file name a",
      "b.yaml: id: must equal the file name b",
    ],
  );
});

void test("an unknown key fails naming it", () => {
  assert.deepEqual(
    lint([
      [
        "install.yaml",
        story({
          budgets: { ...storyBase.budgets, cost: 1 },
          owner: "someone",
          setup: [{ shell: "run a command" }],
        }),
      ],
    ]).findings,
    [
      "install.yaml: owner: unknown key",
      "install.yaml: setup[0].shell: unknown key",
      "install.yaml: budgets.cost: unknown key",
    ],
  );
});

void test("a fault must be one the injector knows", () => {
  assert.deepEqual(
    lint([["install.yaml", story({ faults: [FAULTS[0], "meteor"] })]]).findings,
    ["install.yaml: faults: unknown fault meteor"],
  );
});

void test("an intent that names the tool or a command fails", () => {
  assert.deepEqual(
    lint([["install.yaml", story({ intent: "Run `maia version`." })]]).findings,
    ["install.yaml: intent: needs text that names no tool or command"],
  );
});

void test("invalid YAML and an empty folder fail", () => {
  const [first] = lint([["install.yaml", "id: install\nid: again\n"]]).findings;
  assert.match(first ?? "", /^install\.yaml: yaml: Map keys must be unique/u);
  assert.deepEqual(lint([]).findings.length, 1);
});

void test("the shipped suite is valid, one story per YAML file", () => {
  const directory = dirname(fileURLToPath(import.meta.url));
  const count = readdirSync(directory).filter((name) =>
    name.endsWith(".yaml"),
  ).length;
  assert.ok(count >= 41, "the shipped stories");
  assert.deepEqual(lintStories(directory), { count, findings: [] });
});

void test("a story's KPI module needs the story's YAML", () => {
  const kpi = "export const kpi = {};\n";
  assert.deepEqual(
    lint([
      ["install.yaml", story()],
      ["kpis/install.mjs", kpi],
    ]).findings,
    [],
  );
  assert.deepEqual(
    lint([
      ["install.yaml", story()],
      ["kpis/other.mjs", kpi],
    ]).findings,
    ["kpis/other.mjs: kpi: no story other.yaml"],
  );
});

void test("a story's KPI module may sit in a folder under kpis and still needs the story's YAML", () => {
  const kpi = "export const kpi = {};\n";
  assert.deepEqual(
    lint([
      ["install.yaml", story()],
      ["kpis/release/install.mjs", kpi],
    ]).findings,
    [],
  );
  assert.deepEqual(
    lint([
      ["install.yaml", story()],
      ["kpis/release/other.mjs", kpi],
    ]).findings,
    ["kpis/release/other.mjs: kpi: no story other.yaml"],
  );
});

void test("a story's KPI module never imports measure.mjs, which loads it", () => {
  assert.deepEqual(
    lint([
      ["install.yaml", story()],
      ["kpis/install.mjs", 'import { KPIS } from "../../measure.mjs";\n'],
    ]).findings,
    ["kpis/install.mjs: kpi: imports measure.mjs, which loads this module"],
  );
});

void test("a story's cases module needs the story's YAML and verifier, and never imports the tests that load it", () => {
  const cases = "export const world = [];\n";
  assert.deepEqual(
    lint([
      ["install.yaml", story()],
      ["cases/install.mjs", cases],
    ]).findings,
    [],
  );
  assert.deepEqual(
    lint(
      [
        ["install.yaml", story()],
        ["other.yaml", story({ id: "other", verifier: "verifiers/other.mjs" })],
        ["cases/other.mjs", cases],
        ["cases/gone.mjs", 'import "../verifiers.test.mjs";\n'],
      ],
      ["install", "other"],
    ).findings,
    [
      "cases/gone.mjs: cases: no story gone.yaml",
      "cases/gone.mjs: cases: no verifier verifiers/gone.mjs",
      "cases/gone.mjs: cases: imports verifiers.test.mjs, which loads this module",
    ],
  );
});

void test("a story's cases may be a folder: its index.mjs is the module and no part imports the tests that load it", () => {
  const cases = "export const world = [];\n";
  assert.deepEqual(
    lint([
      ["install.yaml", story()],
      ["cases/install/index.mjs", cases],
      ["cases/install/part.mjs", cases],
    ]).findings,
    [],
  );
  assert.deepEqual(
    lint(
      [
        ["install.yaml", story()],
        ["cases/gone/index.mjs", cases],
        ["cases/install/part.mjs", 'import "../../verifiers.test.mjs";\n'],
      ],
      ["install"],
    ).findings,
    [
      "cases/gone/index.mjs: cases: no story gone.yaml",
      "cases/gone/index.mjs: cases: no verifier verifiers/gone.mjs",
      "cases/install/index.mjs: cases: the folder has no index.mjs",
      "cases/install/part.mjs: cases: imports verifiers.test.mjs, which loads this module",
    ],
  );
});
