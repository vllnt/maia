import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import test from "node:test";

import { CANARY_PLAN } from "../benchmarks/canary-verify.mjs";
import { runIsolatedGit } from "../lib/process.mjs";

import {
  descriptionFindings,
  gateVerdict,
  metricsFindings,
  storyNote,
  touchedStories,
} from "./pre-critic.mjs";

/** `git interpret-trailers --parse` of a description, as the script reads it. @param {string} description */
const parse = (description) =>
  runIsolatedGit({
    arguments: ["interpret-trailers", "--parse"],
    cwd: tmpdir(),
    input: description,
  });

/** @param {string} description */
const findingsOf = (description) =>
  descriptionFindings(description, parse(description));

const growth = "Growth-Accepted: a canary story KPI that proves a fork";
const metrics =
  "Metrics-Accepted: package.pack.bytes[@maiaos/protocol] The protocol\n  gains the worktree outcome event schemas.";

void test("passes a description that names its row and proof and ends in its trailers", () => {
  assert.deepEqual(
    findingsOf(
      `Row sess.wsprep, red story RED-399-F2: the read returned no event.\n\nWhat changes.\n\n${metrics}\n${growth}\n`,
    ),
    [],
  );
  assert.deepEqual(
    findingsOf(
      "No row: CI hygiene.\n\nTest: `scripts/quality/ci-workflow.test.mjs` asserts it.\n",
    ),
    [],
  );
  assert.deepEqual(
    findingsOf("Row SELF-FU12: the `parallel-sessions` story proves it.\n"),
    [],
  );
});

void test("names a missing row and a missing proof", () => {
  assert.deepEqual(findingsOf("sess.fork had no runner.\n\nIt now runs.\n"), [
    "Name the row: `Row <id>` (`Row sess.fork`), or a `No row: <reason>` line.",
    "Name the proof: a test file (`name.test.ts`) or a story (the `fork` story).",
  ]);
});

void test("names each acceptance line the squash would drop", () => {
  assert.deepEqual(
    findingsOf(
      `Row sess.fork, the \`fork\` story.\n\n${growth}\n\nMore prose after it.\n`,
    ),
    [
      "git interpret-trailers does not read every Growth-Accepted line: put them in a trailer-only last paragraph, after a blank line.",
    ],
  );
});

void test("names a trailer paragraph Git cannot read", () => {
  assert.deepEqual(
    findingsOf(
      `Row sess.fork, the \`fork\` story.\n\n${growth}\nand an unindented prose line that is no trailer\nnor a wrapped one either.\n`,
    ),
    [
      "git interpret-trailers does not read every Growth-Accepted line: put them in a trailer-only last paragraph, after a blank line.",
    ],
  );
});

void test("lists every failing metric the description does not accept, at once", () => {
  const rows = [
    { key: "package.pack.bytes[@maiaos/sdk]", verdict: "fail" },
    { key: "package.pack.files[@maiaos/sdk]", verdict: "fail" },
    { key: "package.pack.bytes[@maiaos/protocol]", verdict: "fail" },
    { key: "cli.standalone.bytes", verdict: "accepted" },
    { key: "node.idle.memory.bytes", verdict: "worse" },
  ];
  assert.deepEqual(metricsFindings(rows, `Row a.b\n\n${metrics}\n`), [
    "Add to the last paragraph: Metrics-Accepted: package.pack.bytes[@maiaos/sdk] <reason>",
    "Add to the last paragraph: Metrics-Accepted: package.pack.files[@maiaos/sdk] <reason>",
  ]);
  assert.deepEqual(metricsFindings(rows.slice(3), ""), []);
});

void test("a change touches the stories its benchmark files are named for", () => {
  const ids = ["fork", "sandbox", "secrets", "session-worktrees", "steer"];
  assert.deepEqual(
    touchedStories(ids, [
      "scripts/benchmarks/stories/fork.yaml",
      "scripts/benchmarks/stories/verifiers/sandbox.mjs",
      "scripts/benchmarks/session-worktrees-story.mjs",
      "scripts/benchmarks/secrets.test.mjs",
      "services/node/src/secrets.ts",
    ]),
    ["fork", "sandbox", "secrets", "session-worktrees"],
  );
  assert.deepEqual(touchedStories(ids, ["docs/index.mdx"]), []);
});

void test("notes whether canary verification runs a story's own verifier and plants mistakes for it", () => {
  const tests = 'MUTATIONS = [["steer", []]];\nverify("secrets", { world });';
  const note = (
    /** @type {string} */ id,
    planned = true,
    runsVerifier = true,
  ) => storyNote({ id, planned, runsVerifier, source: "", tests });
  assert.equal(
    note("secrets"),
    "secrets: canary verification runs its own verifier; verifier tests: its own planted-mistake test.",
  );
  assert.equal(
    note("steer", true, false),
    "steer: canary verification does not run its own verifier; verifier tests: the shared missing-outcome mutation alone.",
  );
  assert.equal(
    note("fork", false),
    "fork: not in the canary plan; canary verification never runs it.",
  );
  assert.equal(
    storyNote({
      id: "long-task",
      planned: true,
      runsVerifier: false,
      source: "",
      tests: "",
    }),
    "long-task: canary verification does not run its own verifier; verifier tests: no planted-mistake test.",
  );
});

void test("the canary plan's verified KPIs name the story whose verifier they run", async () => {
  const { KPIS } = await import("../benchmarks/measure.mjs");
  const verifies = Object.keys(CANARY_PLAN).flatMap((id) => {
    const measure = KPIS[id]?.measure;
    return measure !== undefined && "verifies" in measure
      ? [[id, measure.verifies]]
      : [];
  });
  assert.ok(verifies.length > 0, "no KPI of the plan names its verifier");
  verifies.forEach(([id, story]) => {
    assert.equal(story, id);
  });
  assert.deepEqual(
    [
      "backup-and-restore",
      "remote-node",
      "restore-source-stopped",
      "secrets",
    ].filter((id) => verifies.some(([named]) => named === id)),
    ["backup-and-restore", "remote-node", "restore-source-stopped", "secrets"],
  );
});

void test("names an acceptance line Git does not read, even in the last paragraph", () => {
  assert.deepEqual(
    findingsOf(
      `Row sess.fork, the \`fork\` story.\n\nWhat changes.\n${growth}\n`,
    ),
    [
      "git interpret-trailers does not read every Growth-Accepted line: put them in a trailer-only last paragraph, after a blank line.",
    ],
  );
});

void test("accepts a Playwright spec as the proof", () => {
  assert.deepEqual(
    findingsOf("Row sess.fork: `apps/web/e2e/fork.spec.ts` covers it.\n"),
    [],
  );
});

void test("a dirty tree never passes the full gate, whatever the stamp says", () => {
  const scope = "affected packages @maiaos/sdk";
  const stamp = { at: "2026-12-16T17:00:00.000Z", seconds: "300" };
  assert.deepEqual(gateVerdict({ dirty: false, scope, stamp }), {
    findings: [],
    passed: [`The full gate passed at ${stamp.at}: ${scope}.`],
  });
  assert.deepEqual(gateVerdict({ dirty: true, scope, stamp }), {
    findings: [
      `Commit the uncommitted changes, then run \`pnpm check:changed\`: its stamp covers HEAD's committed tree alone, and it lints, typechecks, builds and tests ${scope}.`,
    ],
    passed: [],
  });
});

void test("a story YAML keeps its whole name, and a story with no verifier yet has no planted test", () => {
  assert.deepEqual(
    touchedStories(
      ["new-story", "new"],
      ["scripts/benchmarks/stories/new-story.yaml"],
    ),
    ["new-story"],
  );
});
