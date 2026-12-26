import assert from "node:assert/strict";
import test from "node:test";

import { APPLIED } from "../testing/applied.js";
import { MIGRATION } from "../testing/migration-file.js";
import {
  ACCOUNTABLE,
  agent,
  AGENT_ID,
  BUILD,
  classOf,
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
  liveRoutine,
  native,
  plan,
  printed,
  PROJECT_ID,
  remoteNode,
  REVIEWER,
  SESSION_FILE,
  SESSION_ID,
  skipped,
  unmatchedSkip,
} from "../testing/node.js";

void test("skips a routine of an agent still to create when a live routine has its name", async () => {
  const run = await plan(MIGRATION, {
    flags: ACCOUNTABLE,
    held: { ...FULL, agents: [] },
  });
  assert.deepEqual(
    classOf(run, "agents"),
    counted([item("agent-reviewer", CREATE)]),
  );
  assert.deepEqual(
    classOf(run, "routines"),
    counted([
      item(
        "routine-digest",
        unmatchedSkip(
          "A live routine has this name, and its Agent is still to create.",
        ),
      ),
    ]),
  );
});

void test("skips a session it cannot place when the Node's listing is incomplete, and keeps one the listing shows", async () => {
  const runs = await Promise.all([
    plan(MIGRATION, { held: { truncated: true } }),
    plan(MIGRATION, { held: { sourceFailed: true } }),
    plan(MIGRATION, { held: { ...FULL, truncated: true } }),
    plan(MIGRATION, { held: { natives: [native], sourceFailed: true } }),
  ]);
  assert.deepEqual(
    runs.map((run) => classOf(run, "sessions")),
    [
      counted([item("session-41", INCOMPLETE), SESSION_FILE]),
      counted([item("session-41", INCOMPLETE), SESSION_FILE]),
      counted([
        item("session-41", held(SESSION_ID, "native-id")),
        SESSION_FILE,
      ]),
      counted([item("session-41", CREATE), SESSION_FILE]),
    ],
  );
});

void test("skips an agent whose namesake is disabled or runs on another executor", async () => {
  const runs = await Promise.all(
    [{ state: "disabled" }, { harness: "claude-code" }].map((other) =>
      plan(MIGRATION, {
        held: { ...FULL, agents: [agent(REVIEWER.instructions, other)] },
      }),
    ),
  );
  assert.deepEqual(
    runs.map((run) => classOf(run, "agents")),
    runs.map(() =>
      counted([
        item(
          "agent-reviewer",
          unmatchedSkip(
            "An Agent of this name is disabled, or holds another instruction, executor, effort, model, home Session or goal.",
          ),
        ),
      ]),
    ),
  );
});

void test("skips a host over another transport, and one registered at another address", async () => {
  const [tunnel, moved] = await Promise.all([
    plan(
      {
        ...MIGRATION,
        hosts: [{ ...BUILD, reach: { ...BUILD.reach, transport: "tunnel" } }],
      },
      { held: FULL },
    ),
    plan(MIGRATION, {
      held: { nodes: [remoteNode(BUILD.name, "ops@build-9.example.com")] },
    }),
  ]);
  assert.deepEqual(
    [tunnel, moved].map((run) => classOf(run, "hosts")),
    [
      counted([
        item("host-build", skipped("A Node reaches another machine over ssh.")),
      ]),
      counted([
        item(
          "host-build",
          unmatchedSkip(
            "A remote Node of this name is registered at another address.",
          ),
        ),
      ]),
    ],
  );
});

void test("a host counts while the registry lists it as ready, by its name or by its receipt", async () => {
  const [failed, leaving] = await Promise.all([
    plan(MIGRATION, {
      held: {
        nodes: [{ ...remoteNode(BUILD.name), state: "install_failed" }],
      },
    }),
    plan(MIGRATION, {
      held: {
        ...APPLIED,
        nodes: [{ ...remoteNode(BUILD.name), state: "remove_failed" }],
      },
    }),
  ]);
  assert.deepEqual(
    [failed, leaving].map((run) => classOf(run, "hosts")),
    [
      counted([
        item(
          "host-build",
          unmatchedSkip(
            "The registry holds a remote Node of this name that is not ready.",
          ),
        ),
      ]),
      counted([item("host-build", GONE)]),
    ],
  );
});

void test("skips an agent of the same name and another instruction, and a routine it cannot place", async () => {
  const run = await plan(
    {
      ...MIGRATION,
      routines: [
        DIGEST,
        {
          ...DIGEST,
          agent: undefined,
          executor: "Some Runner",
          name: "weekly",
          sourceId: "routine-weekly",
        },
        {
          ...DIGEST,
          agent: undefined,
          name: "nobody",
          sourceId: "routine-nobody",
        },
      ],
    },
    { held: { ...FULL, agents: [agent("Write the release notes.")] } },
  );
  assert.deepEqual(
    classOf(run, "agents"),
    counted([
      item(
        "agent-reviewer",
        unmatchedSkip(
          "An Agent of this name is disabled, or holds another instruction, executor, effort, model, home Session or goal.",
        ),
      ),
    ]),
  );
  assert.deepEqual(
    classOf(run, "routines"),
    counted([
      item("routine-digest", DEPENDENCY),
      item(
        "routine-weekly",
        skipped(
          "The routine does not fit a Node routine: check its name, executor and prompt.",
        ),
      ),
      item(
        "routine-nobody",
        skipped(
          "A routine names who runs it: give 'agent', 'executor' or 'session'.",
        ),
      ),
    ]),
  );
});

/** Routines of every schedule kind: two an executor runs, one of them paused, and one an agent runs. */
const SCHEDULED = [
  {
    executor: "codex-cli",
    name: "every-half-hour",
    project: "project-orchard",
    prompt: "Check the build queue.",
    schedule: { everyMinutes: 30, startsAt: "2026-10-01T09:00:00.000Z" },
    sourceId: "routine-interval",
  },
  {
    agent: "agent-reviewer",
    name: "release-day",
    project: "project-orchard",
    prompt: "Draft the release notes.",
    schedule: { at: "2027-01-04T09:00:00.000Z" },
    sourceId: "routine-once",
  },
  {
    enabled: false,
    executor: "codex-cli",
    name: "after-each-session",
    project: "project-orchard",
    prompt: "File what the session left open.",
    schedule: { event: "session.completed" },
    sourceId: "routine-event",
  },
] as const;

/** The routine the Node holds once an apply made one of `SCHEDULED`. */
const scheduledLive = (index: number, change: object = {}) => {
  const { name, prompt, schedule, ...rest } = SCHEDULED[index] ?? SCHEDULED[0];
  return liveRoutine(
    {
      name,
      schedule,
      template: {
        ...("agent" in rest
          ? { agentId: AGENT_ID }
          : { executor: rest.executor }),
        projectId: PROJECT_ID,
        prompt,
        ...change,
      },
    },
    {
      id: `routine_${String(index).repeat(32)}`,
      state: "enabled" in rest ? "paused" : "active",
    },
  );
};

void test("plans an interval, a one-time and an event routine, run by an executor or an agent, paused or not", async () => {
  const file = { ...MIGRATION, routines: SCHEDULED };
  const [fresh, same, other] = await Promise.all([
    plan(file, { held: FULL }),
    plan(file, {
      held: {
        ...FULL,
        routines: [0, 1, 2].map((index) => scheduledLive(index)),
      },
    }),
    plan(file, {
      held: {
        ...FULL,
        routines: [scheduledLive(0, { prompt: "Another prompt." })],
      },
    }),
  ]);
  const sourceIds = SCHEDULED.map(({ sourceId }) => sourceId);
  assert.deepEqual(
    classOf(fresh, "routines"),
    counted(sourceIds.map((sourceId) => item(sourceId, CREATE))),
  );
  assert.deepEqual(
    classOf(same, "routines"),
    counted(
      sourceIds.map((sourceId, index) => {
        const found = held(`routine_${String(index).repeat(32)}`, "name");
        return item(sourceId, index === 2 ? { ...found, paused: true } : found);
      }),
    ),
  );
  assert.deepEqual(
    field(field(classOf(other, "routines"), "items"), "0"),
    item(
      "routine-interval",
      unmatchedSkip(
        "A live routine has this name and another definition: disable it, then import again.",
      ),
    ),
  );
});

void test("skips hosts under '--node': a host registers on this machine's Node", async () => {
  const run = await plan(MIGRATION, {
    flags: ["--node", BUILD.name],
    held: { nodes: [remoteNode(BUILD.name)] },
  });
  assert.equal(run.code, 0);
  assert.equal(
    field(field(field(printed(run), "result"), "node"), "name"),
    BUILD.name,
  );
  assert.deepEqual(
    classOf(run, "hosts"),
    counted([
      item(
        "host-build",
        skipped(
          "A host registers on this machine's Node: plan it without '--node'.",
        ),
      ),
    ]),
  );
});
