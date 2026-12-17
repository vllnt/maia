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

const SHIPPED = [
  "audit-trail",
  "backup-and-restore",
  "bad-input",
  "client-gone",
  "confirm-before-change",
  "first-run",
  "flaky-network",
  "fork",
  "idle-footprint",
  "install",
  "json-scripting",
  "login-reuse",
  "long-task",
  "low-memory-host",
  "multi-repository",
  "node-reach",
  "node-settings",
  "non-interactive-permission",
  "observability",
  "parallel-sessions",
  "provider-connect",
  "queue-and-cancel",
  "release-channels",
  "remote-node",
  "restore-source-stopped",
  "resume-after-kill",
  "resume-after-restart",
  "sandbox",
  "schedule",
  "secrets",
  "self-setup",
  "session-worktrees",
  "signed-trigger",
  "start-and-send",
  "steer",
  "sub-agent",
  "team-roles",
  "token-efficiency",
  "unattended-goal",
  "uninstall",
  "update-while-running",
];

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
    verifiers.forEach((id) => {
      writeFileSync(join(root, "verifiers", `${id}.mjs`), "");
    });
    files.forEach(([name, content]) => {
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

void test("the shipped suite holds the 41 stories, all valid", () => {
  const directory = dirname(fileURLToPath(import.meta.url));
  const ids = readdirSync(directory)
    .filter((name) => name.endsWith(".yaml"))
    .map((name) => name.slice(0, -".yaml".length));
  assert.deepEqual(ids, SHIPPED);
  assert.deepEqual(lintStories(directory), { count: 41, findings: [] });
});
