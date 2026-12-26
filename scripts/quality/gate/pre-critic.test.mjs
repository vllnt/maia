import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { CANARY_PLAN } from "../../benchmarks/canary-verify.mjs";

import {
  ciProof,
  ciState,
  descriptionFindings,
  gateVerdict,
  growthFindings,
  metricsFindings,
  parseTrailers,
  storyNote,
  touchedStories,
  verifierSource,
} from "./pre-critic.mjs";

/** @param {string} description */
const findingsOf = (description) =>
  descriptionFindings(description, parseTrailers(description, tmpdir()));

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
      "No row: CI hygiene.\n\nTest: `scripts/quality/ci-guards/ci-workflow.test.mjs` asserts it.\n",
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
      "git interpret-trailers does not read every Growth-Accepted line as written: put them in a trailer-only last paragraph, after a blank line, each wrapped line indented.",
    ],
  );
});

void test("names a trailer paragraph Git cannot read", () => {
  assert.deepEqual(
    findingsOf(
      `Row sess.fork, the \`fork\` story.\n\n${growth}\nand an unindented prose line that is no trailer\nnor a wrapped one either.\n`,
    ),
    [
      "git interpret-trailers does not read every Growth-Accepted line as written: put them in a trailer-only last paragraph, after a blank line, each wrapped line indented.",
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
      "scripts/benchmarks/sessions/session-worktrees-story.mjs",
      "scripts/benchmarks/security/secrets.test.mjs",
      "services/node/src/secrets.ts",
    ]),
    ["fork", "sandbox", "secrets", "session-worktrees"],
  );
  assert.deepEqual(touchedStories(ids, ["docs/index.mdx"]), []);
  assert.deepEqual(
    touchedStories(ids, [
      "scripts/benchmarks/stories/cases/steer/held-failures.mjs",
    ]),
    ["steer"],
  );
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

void test("counts a story's cases module as its own planted-mistake test", () => {
  assert.equal(
    storyNote({
      cases: true,
      id: "team-roles",
      planned: true,
      runsVerifier: true,
      source: "",
      tests: "",
    }),
    "team-roles: canary verification runs its own verifier; verifier tests: its own planted-mistake test.",
  );
});

void test("the canary plan's verified KPIs name the story whose verifier they run", async () => {
  const { KPIS } = await import("../../benchmarks/measure.mjs");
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
      "git interpret-trailers does not read every Growth-Accepted line as written: put them in a trailer-only last paragraph, after a blank line, each wrapped line indented.",
    ],
  );
});

void test("accepts a Playwright spec as the proof", () => {
  assert.deepEqual(
    findingsOf("Row sess.fork: `apps/web/e2e/fork.spec.ts` covers it.\n"),
    [],
  );
});

void test("a dirty tree never passes the full gate, and each verdict names the commit it checked", () => {
  const head = "3db5e42f4a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d";
  const scope = "affected packages @maiaos/sdk";
  const stamp = { at: "2026-12-16T17:00:00.000Z", seconds: "300" };
  assert.deepEqual(gateVerdict({ dirty: false, head, scope, stamp }), {
    findings: [],
    passed: [`The full gate passed on 3db5e42f4 at ${stamp.at}: ${scope}.`],
  });
  assert.deepEqual(gateVerdict({ dirty: true, head, scope, stamp }), {
    findings: [
      `Commit the uncommitted changes on 3db5e42f4, then run \`pnpm check:changed\`: its stamp covers HEAD's committed tree alone, and it lints, typechecks, builds and tests ${scope}.`,
    ],
    passed: [],
  });
  assert.deepEqual(
    gateVerdict({ dirty: false, head, scope, stamp: { at: stamp.at } }),
    {
      findings: [
        `Run \`pnpm check:changed\` on 3db5e42f4: no full pass on its tree is recorded, and it lints, typechecks, builds and tests ${scope}.`,
      ],
      passed: [],
    },
  );
});

const ciHead = "3db5e42f4a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d";
const ciScope = "affected packages @maiaos/node";
const actions = 15_368;
const required = [
  { context: "CI result", integrationId: actions },
  { context: "Deployment-specific identifiers", integrationId: actions },
];
/** @param {import("./pre-critic.mjs").CheckRun} run */
const checkRun = (run) => run;
const resultGreen = checkRun({
  appId: actions,
  conclusion: "success",
  id: 1,
  name: "CI result",
  status: "completed",
});
const identifiersGreen = {
  ...resultGreen,
  id: 2,
  name: required[1]?.context ?? "",
};
const greenRuns = [resultGreen, identifiersGreen];
/** @param {ReadonlyArray<import("./pre-critic.mjs").CheckRun>} runs */
const onHead = (runs) => ({ required, runs, total: runs.length });
/** The gate verdict without a full gate stamp, with `ci` as GitHub reports it. @param {import("./pre-critic.mjs").CiState} ci */
const withoutStamp = (ci) =>
  gateVerdict({
    ci: () => ci,
    dirty: false,
    head: ciHead,
    scope: ciScope,
    stamp: undefined,
  });
/** The finding the verdict gives when `ci` cannot stand in. @param {import("./pre-critic.mjs").CiState} ci */
const unproven = (ci) => withoutStamp(ci).findings.join("");

void test("every required check green on HEAD stands in for a missing full gate pass, and the verdict names CI", () => {
  assert.deepEqual(withoutStamp(onHead(greenRuns)), {
    findings: [],
    passed: [
      `CI passed every required check on 3db5e42f4, in place of a full gate pass on its tree: ${ciScope}.`,
    ],
  });
  const olderFailure = { ...resultGreen, conclusion: "failure", id: 0 };
  assert.equal(
    withoutStamp(onHead([...greenRuns, olderFailure])).findings.length,
    0,
    "the latest run counts",
  );
});

void test("a pending or failed required check never stands in for the full gate", () => {
  const pending = {
    ...identifiersGreen,
    conclusion: undefined,
    status: "in_progress",
  };
  assert.match(
    unproven(onHead([resultGreen, pending])),
    /CI cannot stand in: "Deployment-specific identifiers" is in_progress\.$/u,
  );
  const failed = { ...resultGreen, conclusion: "failure", id: 3 };
  assert.match(
    unproven(onHead([...greenRuns, failed])),
    /"CI result" is failure/u,
  );
});

/** The finding when the latest "CI result" run completed with `conclusion`. @param {string} [conclusion] */
const concluded = (conclusion) =>
  unproven(onHead([...greenRuns, { ...resultGreen, conclusion, id: 3 }]));

void test("a skipped, neutral or blank conclusion never stands in for the full gate", () => {
  assert.match(concluded("skipped"), /"CI result" is skipped\.$/u);
  assert.match(concluded("neutral"), /"CI result" is neutral\.$/u);
  assert.match(concluded(), /"CI result" is unfinished\.$/u);
});

void test("a missing check, no required check or unread CI never stands in for the full gate", () => {
  assert.match(
    unproven(onHead([resultGreen])),
    /"Deployment-specific identifiers" is missing/u,
  );
  assert.match(
    unproven({ required: [], runs: greenRuns, total: 2 }),
    /requires no check/u,
  );
  assert.match(
    unproven({ error: "HTTP 401" }),
    /CI could not be read \(HTTP 401\)/u,
  );
});

void test("a required check reported by another app never counts, and a rule naming no app takes any", () => {
  const otherApp = { ...resultGreen, appId: 9, id: 5 };
  assert.match(
    unproven(onHead([otherApp, identifiersGreen])),
    /"CI result" is missing/u,
  );
  const anyApp = required.map(({ context }) => ({ context }));
  assert.deepEqual(
    ciProof({ required: anyApp, runs: [otherApp, identifiersGreen], total: 2 }),
    { green: true },
  );
});

void test("fewer check runs read than GitHub counts on HEAD never stand in for the full gate", () => {
  assert.deepEqual(ciProof({ required, runs: greenRuns, total: 3 }), {
    green: false,
    reason: "GitHub lists 3 check runs on HEAD and returned 2",
  });
});

/** A fake `gh` that prints each page's `--jq` output, every page with `--paginate` and the first without. @param {ReadonlyArray<ReadonlyArray<unknown>>} runPages */
const pagedGh =
  (runPages) => (/** @type {ReadonlyArray<string>} */ arguments_) => {
    const pages = arguments_.some((argument) => argument.includes("/rules/"))
      ? [required]
      : runPages;
    const read = arguments_.includes("--paginate") ? pages : pages.slice(0, 1);
    return {
      status: 0,
      stderr: "",
      stdout: read
        .flat()
        .map((value) => JSON.stringify(value))
        .join("\n"),
    };
  };

void test("CI reads every page of check runs, so a red check on page 2 keeps the finding", () => {
  const filler = Array.from({ length: 98 }, (_, index) => ({
    ...resultGreen,
    id: 10 + index,
    name: `job ${String(index)}`,
  }));
  const red = { ...resultGreen, conclusion: "failure", id: 200 };
  const total = { total: 101 };
  const ci = ciState(
    pagedGh([
      [total, ...greenRuns, ...filler],
      [total, red],
    ]),
    ciHead,
  );
  assert.equal("runs" in ci ? ci.runs.length : 0, 101);
  assert.deepEqual(ciProof(ci), {
    green: false,
    reason: '"CI result" is failure',
  });
});

/** A fake `gh` whose API call fails. */
const failingGh = () => ({ status: 1, stderr: "HTTP 403\n", stdout: "" });

void test("a gh failure or a listing without a count leaves CI unread", () => {
  assert.deepEqual(ciState(failingGh, ciHead), { error: "HTTP 403" });
  assert.deepEqual(ciState(pagedGh([greenRuns]), ciHead), {
    error: "no check run count",
  });
});

void test("a full gate stamp or a dirty tree decides without reading CI", (context) => {
  const ci = context.mock.fn(() => onHead(greenRuns));
  const stamp = { at: "2026-12-17T05:00:00.000Z", seconds: "300" };
  gateVerdict({ ci, dirty: false, head: ciHead, scope: ciScope, stamp });
  gateVerdict({
    ci,
    dirty: true,
    head: ciHead,
    scope: ciScope,
    stamp: undefined,
  });
  assert.equal(ci.mock.callCount(), 0);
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

/** @param {string} key */
const unread = (key) =>
  `git interpret-trailers does not read every ${key} line as written: put them in a trailer-only last paragraph, after a blank line, each wrapped line indented.`;

void test("names an acceptance trailer the squash's Git reads differently, value for value", () => {
  const row = "Row sess.fork, the `fork` story.\n\n";
  const signed = "Signed-off-by: A Builder <builder@example.com>";
  const planted = {
    divider: `${growth}\n---\nA rule after it.\n`,
    emptyValue: "Instruction-Budget-Accepted:\n",
    heading: `${growth}\n### Notes\n`,
    proseThenSigned: `What changes.\n${growth}\n${signed}\n`,
    unindentedThenSigned: `${growth}\nan unindented wrapped tail\n${signed}\n`,
  };
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(planted).map(([name, last]) => [
        name,
        findingsOf(`${row}${last}`),
      ]),
    ),
    {
      divider: [unread("Growth-Accepted")],
      emptyValue: [unread("Instruction-Budget-Accepted")],
      heading: [unread("Growth-Accepted")],
      proseThenSigned: [unread("Growth-Accepted")],
      unindentedThenSigned: [unread("Growth-Accepted")],
    },
  );
  assert.deepEqual(findingsOf(`${row}${growth}\n${signed}\n`), []);
});

void test("asks for Growth-Accepted once, when the commits already carry one", () => {
  const missing = ["Growth-Accepted: the commit's reason"];
  assert.deepEqual(growthFindings({ growthAccepted: [], missing, net: 450 }), [
    "Add to the last paragraph: Growth-Accepted: the commit's reason",
  ]);
  assert.deepEqual(
    growthFindings({ growthAccepted: [], missing: [], net: 450 }),
    [
      "Add to the last paragraph: Growth-Accepted: <reason> (net +450 source lines, budget +400)",
    ],
  );
  assert.deepEqual(
    growthFindings({ growthAccepted: ["why"], missing: [], net: 450 }),
    [],
  );
  assert.deepEqual(
    growthFindings({ growthAccepted: [], missing: [], net: 399 }),
    [],
  );
});

void test("a story with no verifier file reads as empty instead of throwing", () => {
  const root = mkdtempSync(join(tmpdir(), "pre-critic-"));
  try {
    assert.equal(verifierSource(root, "no-such-story"), "");
    mkdirSync(join(root, "scripts/benchmarks/stories/verifiers"), {
      recursive: true,
    });
    writeFileSync(
      join(root, "scripts/benchmarks/stories/verifiers/fork.mjs"),
      "export default 1;\n",
    );
    assert.equal(verifierSource(root, "fork"), "export default 1;\n");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
