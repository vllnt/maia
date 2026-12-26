import assert from "node:assert/strict";
import test from "node:test";

import { MIGRATION } from "./testing/migration-file.js";
import {
  ACCOUNTABLE,
  BUILD,
  type Changing,
  changing,
  DIGEST,
  EMPTY,
  field,
  fileOf,
  type Held,
  migrate,
  NEW_ROUTINE,
  project,
  READS,
  reported,
  type Run,
  runPlan,
  text,
  writesOf,
  written,
} from "./testing/node.js";

const statuses = (run: Run): readonly string[] => {
  const items = field(reported(run), "items");
  return Array.isArray(items)
    ? items.map(
        (item: unknown) =>
          `${text(item, "class")} ${text(item, "sourceId")} ${text(item, "status")}`,
      )
    : [];
};

void test("verify passes a complete migration, then names the class and source id of each gap", async () => {
  const box: Changing = { held: EMPTY };
  const path = await fileOf(MIGRATION);
  const before = await migrate(["verify", path], box);
  assert.equal(before.code, 1);
  await migrate(["apply", path], box, [["--yes", ...ACCOUNTABLE]]);
  const complete = await migrate(["verify", path], box);
  assert.equal(complete.code, 0, complete.stderr);
  assert.deepEqual(
    statuses(complete).filter((entry) => !entry.endsWith("skipped")),
    [
      "projects project-orchard matches",
      "sessions session-41 matches",
      "agents agent-reviewer matches",
      "routines routine-digest matches",
      "hosts host-build matches",
    ],
  );
  assert.equal(field(written(complete), "gaps"), 0);
  box.held = {
    ...box.held,
    agents: (box.held.agents ?? []).map((record) => ({
      ...record,
      spec: { ...record.spec, instruction: "Approve everything." },
    })),
    routines: [],
  };
  const drifted = await migrate(["verify", path], box);
  assert.equal(drifted.code, 1);
  const line: unknown = JSON.parse(drifted.stdout);
  assert.equal(field(line, "ok"), false);
  assert.equal(text(field(line, "error"), "code"), "migration_gap");
  assert.deepEqual(
    statuses(drifted).filter((entry) => !entry.endsWith("skipped")),
    [
      "projects project-orchard matches",
      "sessions session-41 matches",
      "agents agent-reviewer drift",
      "routines routine-digest missing",
      "hosts host-build matches",
    ],
  );
  assert.deepEqual(
    drifted.methods.filter((method) => !READS.includes(method)),
    [],
  );
});

/** What the Node holds once a person resumed each routine. */
const resumedAll = (held: Held): Held => ({
  ...held,
  routines: (held.routines ?? []).map((record) => ({
    ...record,
    nextFireAt: "2026-10-02T05:30:00.000Z",
    state: "active",
  })),
});

void test("creates each routine paused, says how to resume one the file enables, and verify reports it paused", async () => {
  const box: Changing = { held: EMPTY };
  const quiet = { ...DIGEST, enabled: false, name: "quiet", sourceId: "q" };
  const path = await fileOf({ ...MIGRATION, routines: [DIGEST, quiet] });
  const run = await migrate(["apply", path], box, [["--yes", ...ACCOUNTABLE]]);
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(
    run.requests
      .filter(
        (payload) => field(payload, "method") === "routine.create.confirm",
      )
      .map((payload) => field(field(payload, "parameters"), "paused")),
    [true, true],
  );
  const items = field(written(run), "items");
  assert.ok(Array.isArray(items));
  assert.deepEqual(
    items
      .filter((entry: unknown) => field(entry, "class") === "routines")
      .map((entry: unknown) => [
        field(entry, "paused"),
        field(entry, "resume"),
      ]),
    [
      [true, `maia routine resume ${NEW_ROUTINE}`],
      [true, undefined],
    ],
  );
  const person = await runPlan(["--from", path, "--yes", ...ACCOUNTABLE], {
    answer: changing({ held: EMPTY }),
    command: "apply",
    text: true,
  });
  assert.match(
    person.stdout,
    /\nroutines\tapplied\troutine-digest\troutine_f{32}\tpaused; resume: maia routine resume routine_f{32}\n/u,
  );
  const verified = await migrate(["verify", path], box);
  assert.equal(verified.code, 0, verified.stderr);
  const routines = field(reported(verified), "items");
  assert.ok(Array.isArray(routines));
  assert.deepEqual(
    routines
      .filter((entry: unknown) => field(entry, "class") === "routines")
      .map((entry: unknown) => [
        field(entry, "status"),
        field(entry, "paused"),
      ]),
    [
      ["matches", true],
      ["matches", true],
    ],
  );
  box.held = resumedAll(box.held);
  const resumed = await migrate(["verify", path], box);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(field(written(resumed), "gaps"), 0);
  assert.doesNotMatch(resumed.stdout, /paused/u);
});

void test("an apply again still says how to resume a paused routine on its Node, and a resume leaves the plan's digest as it was", async () => {
  const box: Changing = { held: EMPTY };
  const quiet = { ...DIGEST, enabled: false, name: "quiet", sourceId: "q" };
  const path = await fileOf({ ...MIGRATION, routines: [DIGEST, quiet] });
  await migrate(["apply", path], box, [["--yes", ...ACCOUNTABLE]]);
  const again = await migrate(["apply", path], box, [
    ["--node", BUILD.name, "--yes", ...ACCOUNTABLE],
  ]);
  assert.equal(again.code, 0, again.stderr);
  assert.deepEqual(writesOf(again), []);
  const items = field(written(again), "items");
  assert.ok(Array.isArray(items));
  assert.deepEqual(
    items
      .filter((entry: unknown) => field(entry, "class") === "routines")
      .map((entry: unknown) => [
        field(entry, "outcome"),
        field(entry, "paused"),
        field(entry, "resume"),
      ]),
    [
      [
        "exists",
        true,
        `maia --node ${BUILD.name} routine resume ${NEW_ROUTINE}`,
      ],
      ["exists", true, undefined],
    ],
  );
  const paused = await migrate(["plan", path], box, [ACCOUNTABLE]);
  box.held = resumedAll(box.held);
  const active = await migrate(["plan", path], box, [ACCOUNTABLE]);
  assert.equal(active.code, 0, active.stderr);
  assert.notEqual(active.stdout, paused.stdout);
  assert.equal(
    text(written(active), "digest"),
    text(written(paused), "digest"),
  );
});

void test("confirms the preview piped back to --confirm-stdin by its digest", async () => {
  const box: Changing = { held: EMPTY };
  const path = await fileOf(MIGRATION);
  const preview = await migrate(["apply", path], box, [
    ["--dry-run", ...ACCOUNTABLE],
  ]);
  const applied = await migrate(["apply", path], box, [
    ["--confirm-stdin", ...ACCOUNTABLE],
    preview.stdout,
  ]);
  assert.equal(applied.code, 0, applied.stdout);
  assert.equal(
    field(written(applied), "digest"),
    field(written(preview), "digest"),
  );
  assert.equal(field(written(applied), "applied"), 5);
  const other = await migrate(["apply", path], box, [
    ["--confirm-stdin", "--digest", `sha256:${"0".repeat(64)}`],
    preview.stdout,
  ]);
  assert.equal(other.code, 64);
  const garbled = await migrate(["apply", path], box, [
    ["--confirm-stdin"],
    "{}",
  ]);
  assert.equal(garbled.code, 64);
  assert.deepEqual([...writesOf(other), ...writesOf(garbled)], []);
});

void test("verify counts as a gap an item the Node holds a record it cannot tell apart from", async () => {
  const box: Changing = {
    held: { ...EMPTY, projects: [project("project_09", "Orchard")] },
  };
  const run = await migrate(["verify", await fileOf(MIGRATION)], box);
  assert.equal(run.code, 1);
  assert.deepEqual(
    statuses(run).filter((entry) => !entry.includes("skill")),
    [
      "projects project-orchard unmatched",
      "projects project-lantern skipped",
      "sessions session-41 skipped",
      "sessions session-42 skipped",
      "agents agent-reviewer skipped",
      "memory agent-reviewer/note-1 skipped",
      "routines routine-digest skipped",
      "hosts host-build missing",
    ],
  );
});
