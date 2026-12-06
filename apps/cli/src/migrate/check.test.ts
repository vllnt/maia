import assert from "node:assert/strict";
import test from "node:test";

import { MIGRATION } from "../testing/migration-file.js";

import {
  ACCOUNTABLE,
  type Changing,
  classOf,
  EMPTY,
  field,
  fileOf,
  migrate,
  reported,
  REVIEWER,
  type Run,
  text,
  UNACCOUNTABLE,
  undone,
  writesOf,
} from "./testing/node.js";

/** The refusal the Node's routine check gives an interval too short. */
const TOO_SHORT = {
  code: "routine_interval_too_short",
  fix: "Fire the routine at most once every 15 minutes.",
  forecast: "refuse",
  reason: "A routine fires at most once every 15 minutes.",
};

const writesTo = (run: Run, prefix: string): readonly string[] =>
  writesOf(run).filter((method) => method.startsWith(prefix));

void test("plan forecasts each refusal the apply gives, with its code and fix, and the apply sends none of those items and applies the rest", async () => {
  const box: Changing = { held: EMPTY };
  const path = await fileOf(MIGRATION);
  const unnamed = await migrate(["plan", path], box);
  assert.equal(unnamed.code, 0, unnamed.stderr);
  const { forecast: _refuse, ...unaccountable } = UNACCOUNTABLE;
  assert.deepEqual(classOf(unnamed, "agents"), {
    count: 1,
    create: 0,
    exists: 0,
    items: [
      {
        ...unaccountable,
        action: "refuse",
        commandId: "<commandId>",
        contentHash: "<contentHash>",
        sourceId: "agent-reviewer",
      },
    ],
    refuse: 1,
    skip: 0,
  });
  const codes = (run: Run, kind: string) => {
    const items = field(classOf(run, kind), "items");
    return Array.isArray(items)
      ? items.map(
          (entry: unknown) =>
            `${kind} ${text(entry, "action")} ${text(entry, "code")}`,
        )
      : [];
  };
  assert.deepEqual(codes(unnamed, "routines"), [
    "routines refuse dependency_not_applied",
  ]);
  const short = await migrate(
    ["plan", path],
    {
      held: {
        ...EMPTY,
        forecast: (entry) =>
          field(entry, "class") === "routines" ? TOO_SHORT : undefined,
      },
    },
    [ACCOUNTABLE],
  );
  assert.deepEqual(
    ["agents", "routines"].flatMap((kind) => codes(short, kind)),
    ["agents create undefined", "routines refuse routine_interval_too_short"],
  );
  const applied = await migrate(["apply", path], box, [["--yes"]]);
  assert.equal(applied.code, 1);
  assert.deepEqual(undone(applied), [
    "agents agent-reviewer accountable_required",
    "routines routine-digest dependency_not_applied",
  ]);
  assert.match(applied.stdout, /--accountable actor_local_user/u);
  assert.deepEqual(
    [...writesTo(applied, "agents."), ...writesTo(applied, "routine.")],
    [],
  );
  assert.equal(field(reported(applied), "applied"), 3);
});

void test("refuses an agent no Node takes and what runs on it, and refuses before any write an accountable actor that is no id", async () => {
  const box: Changing = { held: EMPTY };
  const foreign = await fileOf({
    ...MIGRATION,
    agents: [{ ...REVIEWER, executor: "other-cli" }],
  });
  const harness = await migrate(["apply", foreign], box, [
    ["--yes", ...ACCOUNTABLE],
  ]);
  assert.equal(harness.code, 1);
  assert.deepEqual(undone(harness), [
    "agents agent-reviewer invalid_argument",
    "routines routine-digest dependency_not_applied",
  ]);
  const actor = await migrate(["apply", await fileOf(MIGRATION)], box, [
    ["--yes", "--accountable", "user@example.com"],
  ]);
  assert.equal(actor.code, 64);
  assert.deepEqual(
    [...writesTo(harness, "agents."), ...writesTo(harness, "routine.")],
    [],
  );
  assert.deepEqual(writesOf(actor), []);
});
