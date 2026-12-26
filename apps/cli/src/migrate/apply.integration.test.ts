import assert from "node:assert/strict";
import test from "node:test";

import { MIGRATION } from "./testing/migration-file.js";
import {
  ACCOUNTABLE,
  APPLY_OUTCOMES,
  type Changing,
  commandOf,
  DIGEST,
  EMPTY,
  field,
  fileOf,
  migrate,
  NEW_AGENT,
  NEW_ROUTINE,
  ORCHARD_COMMAND,
  outcomes,
  project,
  reported,
  SESSION_ID,
  text,
  undone,
  writesOf,
  written,
} from "./testing/node.js";

void test("applies each item through its class's own preview and confirmation, with its receipt", async () => {
  const box: Changing = { held: EMPTY };
  const path = await fileOf(MIGRATION);
  const run = await migrate(["apply", path], box, [["--yes", ...ACCOUNTABLE]]);
  assert.equal(run.code, 0, run.stdout);
  assert.deepEqual(outcomes(run), APPLY_OUTCOMES);
  assert.deepEqual(writesOf(run), [
    "project.register",
    "session.adopt.preview",
    "session.adopt.confirm",
    "agents.change.preview",
    "agents.change.confirm",
    "routine.create.preview",
    "routine.create.confirm",
    "node.remote.register.preview",
    "node.remote.register.confirm",
  ]);
  const items = field(written(run), "items");
  assert.ok(Array.isArray(items));
  const applied = items.filter(
    (item: unknown) => field(item, "outcome") === "applied",
  );
  assert.deepEqual(
    applied.map((item: unknown) => [
      field(item, "commandId"),
      field(item, "receiptId"),
    ]),
    [
      [ORCHARD_COMMAND, "receipt_project_02"],
      [commandOf("sessions", "session-41"), `receipt_${SESSION_ID}`],
      [commandOf("agents", "agent-reviewer"), `receipt_${NEW_AGENT}`],
      [commandOf("routines", "routine-digest"), `receipt_${NEW_ROUTINE}`],
      [commandOf("hosts", "host-build"), "receipt_build-1"],
    ],
  );
  assert.equal(field(written(run), "applied"), 5);
});

void test("a second apply creates nothing and reports each item as there", async () => {
  const box: Changing = { held: EMPTY };
  const path = await fileOf(MIGRATION);
  await migrate(["apply", path], box, [["--yes", ...ACCOUNTABLE]]);
  const again = await migrate(["apply", path], box, [["--yes"]]);
  assert.equal(again.code, 0, again.stderr);
  assert.deepEqual(writesOf(again), []);
  assert.deepEqual(
    outcomes(again),
    APPLY_OUTCOMES.map((line) => line.replace(/applied$/u, "exists")),
  );
  assert.equal(field(written(again), "applied"), 0);
});

void test("applies by the digest of a reviewed plan, and refuses a stale one before any write", async () => {
  const box: Changing = { held: EMPTY };
  const path = await fileOf(MIGRATION);
  const reviewed = await migrate(["plan", path], box, [ACCOUNTABLE]);
  const digest = text(written(reviewed), "digest");
  const changed = await fileOf({
    ...MIGRATION,
    routines: [{ ...DIGEST, prompt: "Summarise last week instead." }],
  });
  const stale = await migrate(["apply", changed], box, [
    ["--digest", digest, ...ACCOUNTABLE],
  ]);
  assert.equal(stale.code, 70);
  assert.match(stale.stderr, /revision_conflict/u);
  assert.equal(stale.stdout, "");
  assert.deepEqual(writesOf(stale), []);
  const moved = await migrate(
    ["apply", path],
    {
      held: { ...EMPTY, projects: [project("project_09", "Orchard")] },
    },
    [["--digest", digest, ...ACCOUNTABLE]],
  );
  assert.equal(moved.code, 70);
  assert.deepEqual(writesOf(moved), []);
  const applied = await migrate(["apply", path], box, [
    ["--digest", digest, ...ACCOUNTABLE],
  ]);
  assert.equal(applied.code, 0, applied.stderr);
  assert.equal(field(written(applied), "digest"), digest);
  assert.equal(field(written(applied), "applied"), 5);
});

void test("a refused item stops no other item, and an apply again reports the same refusal", async () => {
  const box: Changing = { held: EMPTY, refuses: "routine.create.preview" };
  const path = await fileOf(MIGRATION);
  const first = await migrate(["apply", path], box, [
    ["--yes", ...ACCOUNTABLE],
  ]);
  assert.equal(first.code, 1);
  assert.deepEqual(
    outcomes(first).filter((entry) => !entry.endsWith("skipped")),
    [
      "projects project-orchard applied",
      "sessions session-41 applied",
      "agents agent-reviewer applied",
      "routines routine-digest refused",
      "hosts host-build applied",
    ],
  );
  const line: unknown = JSON.parse(first.stdout);
  assert.equal(field(line, "ok"), false);
  assert.match(
    text(field(line, "error"), "message"),
    /^refused 1; first routines routine-digest: node_unavailable/u,
  );
  assert.deepEqual(undone(first), ["routines routine-digest node_unavailable"]);
  assert.equal(field(reported(first), "applied"), 4);
  const again = await migrate(["apply", path], box, [
    ["--yes", ...ACCOUNTABLE],
  ]);
  assert.equal(again.code, 1);
  assert.deepEqual(undone(again), ["routines routine-digest node_unavailable"]);
  assert.deepEqual(writesOf(again), ["routine.create.preview"]);
  assert.equal(field(reported(again), "applied"), 0);
  delete box.refuses;
  const fixed = await migrate(["apply", path], box, [
    ["--yes", ...ACCOUNTABLE],
  ]);
  assert.equal(fixed.code, 0, fixed.stderr);
  assert.deepEqual(writesOf(fixed), [
    "routine.create.preview",
    "routine.create.confirm",
  ]);
});

void test("an item that refers to a refused item is not attempted, and every other item applies", async () => {
  const box: Changing = { held: EMPTY, refuses: "project.register" };
  const run = await migrate(["apply", await fileOf(MIGRATION)], box, [
    ["--yes", ...ACCOUNTABLE],
  ]);
  assert.equal(run.code, 1);
  assert.deepEqual(undone(run), [
    "projects project-orchard node_unavailable",
    "sessions session-41 dependency_not_applied",
    "agents agent-reviewer dependency_not_applied",
    "routines routine-digest dependency_not_applied",
  ]);
  assert.deepEqual(writesOf(run), [
    "project.register",
    "node.remote.register.preview",
    "node.remote.register.confirm",
  ]);
  assert.match(
    text(field(JSON.parse(run.stdout), "error"), "message"),
    /^refused 1, not-attempted 3; first projects project-orchard/u,
  );
});

void test("a dry run reports each item to create as pending and writes nothing", async () => {
  const box: Changing = { held: EMPTY };
  const run = await migrate(["apply", await fileOf(MIGRATION)], box, [
    ["--dry-run", ...ACCOUNTABLE],
  ]);
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(writesOf(run), []);
  assert.deepEqual(
    outcomes(run),
    APPLY_OUTCOMES.map((line) => line.replace(/applied$/u, "pending")),
  );
});

void test("refuses before any write an apply that no one confirms", async () => {
  const box: Changing = { held: EMPTY };
  const path = await fileOf(MIGRATION);
  const unconfirmed = await migrate(["apply", path], box, [ACCOUNTABLE]);
  assert.equal(unconfirmed.code, 64);
  const piped = await migrate(["apply", path], box, [["--confirm-stdin"]]);
  assert.equal(piped.code, 64);
  assert.deepEqual([unconfirmed, piped].flatMap(writesOf), []);
});
