import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import test from "node:test";

import { runIsolatedGit } from "../lib/process.mjs";

import { descriptionFindings, metricsFindings } from "./pre-critic.mjs";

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
      "A Growth-Accepted line sits outside the last paragraph, where the squash drops it: move it there.",
    ],
  );
});

void test("names a trailer paragraph Git cannot read", () => {
  assert.deepEqual(
    findingsOf(
      `Row sess.fork, the \`fork\` story.\n\n${growth}\nand an unindented prose line that is no trailer\nnor a wrapped one either.\n`,
    ),
    [
      "git interpret-trailers reads Growth-Accepted differently from the merge queue: keep the last paragraph trailers alone, each wrapped line indented.",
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
