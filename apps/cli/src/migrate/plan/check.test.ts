import assert from "node:assert/strict";
import test from "node:test";

import { MIGRATION } from "../../testing/migration-file.js";
import {
  ACCOUNTABLE,
  type Changing,
  classOf,
  DIGEST,
  EMPTY,
  field,
  fileOf,
  MANAGED,
  migrate,
  nodeHolding,
  plan,
  reported,
  REVIEWER,
  type Run,
  text,
  UNACCOUNTABLE,
  undone,
  writesOf,
  written,
} from "../testing/node.js";

/** A refusal of the Node's session check. */
const SESSION_REFUSED = {
  code: "executor_unavailable",
  fix: "Install the session's executor on this Node.",
  forecast: "refuse",
  reason: "The Node has no executor of this name.",
};

/** The refusal the Node's routine check gives an interval too short. */
const TOO_SHORT = {
  code: "routine_interval_too_short",
  fix: "Fire the routine at most once every 5 minutes.",
  forecast: "refuse",
  reason: "A routine fires at most once every 5 minutes.",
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

/** A Node whose routine check names the moment it checked, as a past one-time routine's does. */
const checkedAt = (code: string) => {
  let checks = 0;
  return {
    forecast: (entry: unknown) => {
      if (field(entry, "class") !== "routines") return;
      checks += 1;
      return {
        code,
        fix: "Give the routine a time in the future.",
        forecast: "refuse",
        reason: `The schedule has no slot after 2026-10-01T00:00:0${String(checks)}.000Z.`,
      };
    },
  };
};

void test("the digest binds a refused item by its code and needs, not by the Node's wording, so a reviewed plan still applies", async () => {
  const held = { ...EMPTY, ...checkedAt("routine_schedule_invalid") };
  const [first, second, other] = await Promise.all([
    plan(MIGRATION, { flags: ACCOUNTABLE, held }),
    plan(MIGRATION, { flags: ACCOUNTABLE, held }),
    plan(MIGRATION, {
      flags: ACCOUNTABLE,
      held: { ...EMPTY, ...checkedAt("routine_interval_too_short") },
    }),
  ]);
  const digests = [first, second, other].map((run) =>
    field(written(run), "digest"),
  );
  assert.notEqual(first.stdout, second.stdout);
  assert.equal(digests[0], digests[1]);
  assert.notEqual(digests[0], digests[2]);
  const box: Changing = { held };
  const path = await fileOf(MIGRATION);
  const reviewed = await migrate(["plan", path], box, [ACCOUNTABLE]);
  const applied = await migrate(["apply", path], box, [
    ["--digest", text(written(reviewed), "digest"), ...ACCOUNTABLE],
  ]);
  assert.deepEqual(undone(applied), [
    "routines routine-digest routine_schedule_invalid",
  ]);
});

/** A fresh Node's time to inspect one new Project's folder; it checks one item at a time. */
const INSPECTION_MS = 350;
/** The deadline of a `migration.plan.check` request (`packages/sdk/src/node/deadlines/deadlines.ts`). */
const REQUEST_DEADLINE_MS = 5000;

/** The items of a check request. */
const checkedOf = (payload: unknown): readonly unknown[] => {
  const items = field(field(payload, "parameters"), "items");
  return Array.isArray(items) ? items : [];
};

/** A Node that takes INSPECTION_MS per item: a check past the deadline ends with its outcome unknown, as the SDK reports it. */
const slowCheck = (payload: unknown) =>
  field(payload, "method") === "migration.plan.check" &&
  checkedOf(payload).length * INSPECTION_MS > REQUEST_DEADLINE_MS
    ? {
        error: {
          code: "outcome_unknown",
          message: "Local request outcome unknown.",
          retryable: false,
        },
        ok: false as const,
      }
    : nodeHolding({
        ...EMPTY,
        forecast: (item) =>
          field(item, "rootPath") === "/srv/project-13" ? NOT_GIT : undefined,
      })(payload);

const NOT_GIT = {
  code: "repository_invalid",
  fix: "Point 'path' at the folder of a Git repository.",
  forecast: "refuse",
  reason: "The selected directory is not an inspectable Git repository.",
};

void test("plans 60 new Projects on a Node that inspects each in 0.35 s: checks of 8 in order, each inside the request deadline", async () => {
  const projects = Array.from({ length: 60 }, (_, index) => ({
    name: `Project ${String(index)}`,
    path: `/srv/project-${String(index)}`,
    sourceId: `project-${String(index)}`,
  }));
  const run = await plan(
    { origin: MIGRATION.origin, projects, schema: MIGRATION.schema },
    { answer: slowCheck },
  );
  assert.equal(run.code, 0, run.stdout);
  const checks = run.requests.filter(
    (payload) => field(payload, "method") === "migration.plan.check",
  );
  assert.deepEqual(
    checks.map((payload) => checkedOf(payload).length),
    [8, 8, 8, 8, 8, 8, 8, 4],
  );
  assert.deepEqual(
    checks.flatMap((payload) =>
      checkedOf(payload).map((item) => field(item, "rootPath")),
    ),
    projects.map(({ path }) => path),
  );
  const planned = classOf(run, "projects");
  assert.equal(field(planned, "create"), 59);
  const { forecast: _refuse, ...refused } = NOT_GIT;
  assert.deepEqual(field(field(planned, "items"), "13"), {
    ...refused,
    action: "refuse",
    commandId: "<commandId>",
    contentHash: "<contentHash>",
    sourceId: "project-13",
  });
});

void test("a plan fails when the Node's check answers a forecast count other than the items sent", async () => {
  const run = await plan(MIGRATION, {
    answer: (payload) =>
      field(payload, "method") === "migration.plan.check"
        ? {
            ok: true,
            result: { items: [], method: "migration.plan.check" },
          }
        : nodeHolding(EMPTY)(payload),
    flags: ACCOUNTABLE,
  });
  assert.equal(run.code, 69);
  assert.equal(run.stdout, "");
  assert.match(run.stderr, /forecast count/u);
});

void test("plan refuses an agent whose home Session the Node's check refuses, and the apply sends neither", async () => {
  const held = {
    ...EMPTY,
    forecast: (entry: unknown) =>
      field(entry, "class") === "sessions" ? SESSION_REFUSED : undefined,
  };
  const path = await fileOf(MANAGED);
  const planned = await migrate(["plan", path], { held }, [ACCOUNTABLE]);
  const items = field(classOf(planned, "agents"), "items");
  assert.ok(Array.isArray(items));
  assert.deepEqual(
    items.map((entry: unknown) => [text(entry, "code"), text(entry, "fix")]),
    [["dependency_not_applied", "Fix the sessions item session-41 first."]],
  );
  const applied = await migrate(["apply", path], { held }, [
    ["--yes", ...ACCOUNTABLE],
  ]);
  assert.deepEqual(
    [
      ...writesTo(applied, "session.adopt"),
      ...writesTo(applied, "agents."),
      ...writesTo(applied, "goal."),
    ],
    [],
  );
});

void test("plan refuses a routine whose target Session the Node's check refuses, and the apply sends neither", async () => {
  const { agent: _agent, ...unrun } = DIGEST;
  const held = {
    ...EMPTY,
    forecast: (entry: unknown) =>
      field(entry, "class") === "sessions" ? SESSION_REFUSED : undefined,
  };
  const path = await fileOf({
    ...MIGRATION,
    routines: [{ ...unrun, session: { sourceId: "session-41" } }],
  });
  const planned = await migrate(["plan", path], { held }, [ACCOUNTABLE]);
  const items = field(classOf(planned, "routines"), "items");
  assert.ok(Array.isArray(items));
  assert.deepEqual(
    items.map((entry: unknown) => text(entry, "code")),
    ["dependency_not_applied"],
  );
  const applied = await migrate(["apply", path], { held }, [
    ["--yes", ...ACCOUNTABLE],
  ]);
  assert.deepEqual(
    [...writesTo(applied, "session.adopt"), ...writesTo(applied, "routine.")],
    [],
  );
});
