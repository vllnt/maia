import assert from "node:assert/strict";
import test from "node:test";

import { APPLIED } from "../testing/applied.js";
import { MIGRATION } from "../testing/migration-file.js";
import {
  ACCOUNTABLE,
  adoption,
  agent,
  AGENT_ID,
  BUILD,
  classOf,
  commandOf,
  counted,
  CREATE,
  DEPENDENCY,
  DIGEST,
  field,
  FULL,
  GONE,
  held,
  INCOMPLETE,
  item,
  LANTERN,
  native,
  ORCHARD_COMMAND,
  plan,
  planOf,
  printed,
  project,
  PROJECT_ID,
  REVIEWER,
  routine,
  ROUTINE_ID,
  type Run,
  SAME_NAME,
  SESSION_FILE,
  SESSION_ID,
  UNLISTED,
} from "../testing/node.js";

void test("plans the synthetic set-up on a Node that holds nothing: counts, hashes, the Node and one digest", async () => {
  const run = await plan(MIGRATION, { flags: ACCOUNTABLE });
  assert.equal(run.code, 0);
  assert.equal(run.stderr, "");
  assert.equal(run.stdout.trimEnd().split("\n").length, 1);
  assert.deepEqual(
    printed(run),
    planOf({
      agents: counted([item("agent-reviewer", CREATE)]),
      hosts: counted([item("host-build", CREATE)]),
      projects: counted([item("project-orchard", CREATE), LANTERN]),
      routines: counted([item("routine-digest", CREATE)]),
      sessions: counted([item("session-41", UNLISTED), SESSION_FILE]),
    }),
  );
});

void test("forecasts an adoption for a native session the Node lists, and skips one the Node does not list", async () => {
  const [listed, other, absent] = await Promise.all([
    plan(MIGRATION, { held: { natives: [native] } }),
    plan(MIGRATION, {
      held: { natives: [{ ...native, nativeId: "thread-9" }] },
    }),
    plan(MIGRATION),
  ]);
  assert.deepEqual(
    [listed, other, absent].map((run) => classOf(run, "sessions")),
    [
      counted([item("session-41", CREATE), SESSION_FILE]),
      counted([item("session-41", UNLISTED), SESSION_FILE]),
      counted([item("session-41", UNLISTED), SESSION_FILE]),
    ],
  );
  assert.deepEqual(
    listed.requests
      .filter(
        (payload) => field(payload, "method") === "discovery.sessions.list",
      )
      .map((payload) => field(field(payload, "parameters"), "adopted")),
    [undefined],
  );
});

void test("forecasts a refusal for a native session that still runs, as its adoption refuses", async () => {
  const run = await plan(MIGRATION, {
    flags: ACCOUNTABLE,
    held: {
      natives: [
        { ...native, liveness: "live", livenessEvidence: "pid-record" },
      ],
    },
  });
  assert.equal(run.code, 0);
  assert.deepEqual(
    classOf(run, "sessions"),
    counted([
      item("session-41", {
        action: "refuse",
        code: "adoption_refused",
        fix: "End it in the app that runs it, then plan again.",
        reason: "The session is running (pid-record).",
      }),
      SESSION_FILE,
    ]),
  );
});

void test("reads every page of the Node's native sessions", async () => {
  const run = await plan(MIGRATION, {
    held: { natives: [{ ...native, nativeId: "thread-9" }, adoption] },
  });
  assert.deepEqual(
    run.requests
      .filter(
        (payload) => field(payload, "method") === "discovery.sessions.list",
      )
      .map((payload) => field(field(payload, "parameters"), "cursor")),
    [undefined, "1"],
  );
  assert.deepEqual(
    classOf(run, "sessions"),
    counted([item("session-41", held(SESSION_ID, "native-id")), SESSION_FILE]),
  );
});

void test("meets what the Node holds: a Project by its receipt, the rest by name, definition and native id", async () => {
  const run = await plan(MIGRATION, { held: FULL });
  assert.equal(run.code, 0);
  assert.deepEqual(
    printed(run),
    planOf({
      agents: counted([item("agent-reviewer", held(AGENT_ID, "name"))]),
      hosts: counted([item("host-build", held(BUILD.name, "name"))]),
      projects: counted([
        item("project-orchard", held(PROJECT_ID, "source-id")),
        LANTERN,
      ]),
      routines: counted([item("routine-digest", held(ROUTINE_ID, "name"))]),
      sessions: counted([
        item("session-41", held(SESSION_ID, "native-id")),
        SESSION_FILE,
      ]),
    }),
  );
});

void test("skips a Project of the same name, and binds nothing to it", async () => {
  const run = await plan(MIGRATION, { held: { ...FULL, applied: {} } });
  assert.equal(run.code, 0);
  assert.deepEqual(
    printed(run),
    planOf({
      agents: counted([item("agent-reviewer", DEPENDENCY)]),
      hosts: counted([item("host-build", held(BUILD.name, "name"))]),
      projects: counted([item("project-orchard", SAME_NAME), LANTERN]),
      routines: counted([item("routine-digest", DEPENDENCY)]),
      sessions: counted([item("session-41", DEPENDENCY), SESSION_FILE]),
    }),
  );
  assert.deepEqual(
    run.methods.filter(
      (method) => method === "agents.list" || method === "routine.list",
    ),
    [],
  );
});

void test("meets an item an earlier apply made by its source id, whatever its name is now, and marks the drift", async () => {
  const run = await plan(MIGRATION, {
    held: {
      applied: { [ORCHARD_COMMAND]: "project_07" },
      projects: [project("project_01", "Other"), project("project_07", "New")],
    },
  });
  assert.deepEqual(
    run.methods.filter((method) => method === "project.list"),
    ["project.list", "project.list"],
  );
  assert.deepEqual(
    classOf(run, "projects"),
    counted([
      item("project-orchard", {
        ...held("project_07", "source-id"),
        drift: true,
      }),
      LANTERN,
    ]),
  );
});

void test("keeps the source ids of another origin apart", async () => {
  const run = await plan(
    { ...MIGRATION, origin: "studio-server" },
    {
      held: {
        applied: { [ORCHARD_COMMAND]: "project_07" },
        projects: [project("project_07", "Renamed")],
      },
    },
  );
  assert.deepEqual(
    classOf(run, "projects"),
    counted([item("project-orchard", CREATE), LANTERN]),
  );
});

void test("skips an item an earlier apply made that the Node lists no more, and what refers to it, whatever its own receipt says", async () => {
  const run = await plan(MIGRATION, {
    held: {
      applied: {
        [commandOf("agents", "agent-reviewer")]: AGENT_ID,
        [ORCHARD_COMMAND]: "project_07",
      },
    },
  });
  assert.equal(run.code, 0);
  assert.deepEqual(
    classOf(run, "projects"),
    counted([item("project-orchard", GONE), LANTERN]),
  );
  assert.deepEqual(
    ["agents", "routines"].map((name) => classOf(run, name)),
    [
      counted([item("agent-reviewer", DEPENDENCY)]),
      counted([item("routine-digest", DEPENDENCY)]),
    ],
  );
});

const CLASSES = ["agents", "routines", "sessions", "hosts"];

const SOURCE_IDS = [
  "agent-reviewer",
  "routine-digest",
  "session-41",
  "host-build",
];

/** The decision of the first item of each class a receipt can match, besides Projects. */
const firstOf = (run: Run): readonly unknown[] =>
  CLASSES.map((name) => field(field(classOf(run, name), "items"), "0"));

void test("a receipt counts while the Node lists its record: a disabled Agent, a routine no longer live, a released adoption and a removed host are skipped", async () => {
  const [listed, removed, fired, unknown] = await Promise.all([
    plan(MIGRATION, { held: APPLIED }),
    plan(MIGRATION, {
      held: {
        ...APPLIED,
        agents: [agent(REVIEWER.instructions, { state: "disabled" })],
        natives: [native],
        nodes: [],
      },
    }),
    plan(MIGRATION, {
      held: {
        ...APPLIED,
        routines: [
          {
            ...routine(DIGEST.prompt),
            nextFireAt: undefined,
            state: "disabled",
          },
        ],
      },
    }),
    plan(MIGRATION, { held: { ...APPLIED, natives: [], truncated: true } }),
  ]);
  const ids = [AGENT_ID, ROUTINE_ID, SESSION_ID, BUILD.name];
  assert.deepEqual(
    firstOf(listed),
    SOURCE_IDS.map((sourceId, index) =>
      item(sourceId, held(ids[index] ?? "", "source-id")),
    ),
  );
  assert.deepEqual(firstOf(removed), [
    item("agent-reviewer", GONE),
    item("routine-digest", DEPENDENCY),
    item("session-41", GONE),
    item("host-build", GONE),
  ]);
  assert.deepEqual(firstOf(fired)[1], item("routine-digest", GONE));
  assert.deepEqual(firstOf(unknown)[2], item("session-41", INCOMPLETE));
});
