import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import * as Effect from "effect/Effect";

import type { CliNodeConnector } from "../local-node/index.js";
import { MIGRATION } from "../testing/migration-file.js";
import { NODE_STATUS } from "../testing/node-status.js";

import {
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
  HASH,
  type Held,
  held,
  INCOMPLETE,
  item,
  keysOf,
  LANTERN,
  liveRoutine,
  MANAGED,
  MEMORY_REASON,
  native,
  ORCHARD_COMMAND,
  plan,
  planOf,
  printed,
  project,
  PROJECT_ID,
  READS,
  remoteNode,
  REVIEWER,
  routine,
  ROUTINE_ID,
  type Run,
  runPlan,
  SAME_NAME,
  SESSION_FILE,
  SESSION_ID,
  SKILLS_REASON,
  skipped,
  UNLISTED,
  unmatchedSkip,
  useMigrationFiles,
  written,
} from "./testing/migration-node.js";

useMigrationFiles();

void test("plans the synthetic set-up on a Node that holds nothing: counts, hashes, the Node and one digest", async () => {
  const run = await plan(MIGRATION);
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

/** A Node on which an earlier apply made every importable item of the synthetic file. */
const APPLIED: Held = {
  ...FULL,
  applied: {
    [commandOf("agents", "agent-reviewer")]: AGENT_ID,
    [commandOf("hosts", "host-build")]: BUILD.name,
    [commandOf("routines", "routine-digest")]: ROUTINE_ID,
    [commandOf("sessions", "session-41")]: SESSION_ID,
    [ORCHARD_COMMAND]: PROJECT_ID,
  },
};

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

void test("skips a routine of an agent still to create when a live routine has its name", async () => {
  const run = await plan(MIGRATION, { held: { ...FULL, agents: [] } });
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
            "An Agent of this name is disabled, or holds another instruction, executor, effort, home Session or goal.",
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
          "An Agent of this name is disabled, or holds another instruction, executor, effort, home Session or goal.",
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
      sourceIds.map((sourceId, index) =>
        item(sourceId, held(`routine_${String(index).repeat(32)}`, "name")),
      ),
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

void test("sends the Node reads and nothing else, whatever it holds", async () => {
  const runs = await Promise.all([
    plan(MIGRATION),
    plan(MANAGED, { held: FULL }),
    plan(MANAGED, { flags: ["--node", BUILD.name], held: FULL }),
    plan({ origin: MIGRATION.origin, schema: "maia.migration/v1" }),
  ]);
  assert.deepEqual(
    runs.map(({ code }) => code),
    [0, 0, 0, 0],
  );
  assert.deepEqual(
    runs.map(({ methods }) => [...new Set(methods)].toSorted()),
    [
      [
        "discovery.sessions.list",
        "node.remote.list",
        "project.list",
        "receipt.get",
      ],
      READS,
      READS.filter((method) => method !== "node.remote.list"),
      [],
    ],
  );
});

const digestOf = (run: Run): unknown => field(written(run), "digest");

void test("gives the same digest for the same file and Node, and another when the file, what the Node holds or the Node changes", async () => {
  const [first, second, edited, fuller, remote, restarted] = await Promise.all([
    plan(MIGRATION),
    plan(MIGRATION),
    plan({
      ...MIGRATION,
      routines: [{ ...DIGEST, prompt: "Summarise the open pull requests." }],
    }),
    plan(MIGRATION, { held: FULL }),
    plan(MIGRATION, {
      flags: ["--node", BUILD.name],
      held: { nodes: [remoteNode(BUILD.name)] },
    }),
    plan(MIGRATION, { held: { instanceId: "instance_cli_status_02" } }),
  ]);
  assert.match(String(digestOf(first)), HASH);
  assert.equal(second.stdout, first.stdout);
  assert.equal(
    new Set([first, edited, fuller, remote, restarted].map(digestOf)).size,
    5,
  );
});

const sha256 = (text: string): string =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

/** A value as JSON with its keys sorted at every depth, written apart from the command's own code. */
const sortedJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  return `{${Object.keys(value)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${sortedJson(field(value, key))}`)
    .join(",")}}`;
};

/** The same value with the keys of every object in the opposite order. */
const reversed = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(reversed);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toReversed()
      .map(([key, nested]) => [key, reversed(nested)]),
  );
};

/** The content hash the plan printed for one item of a class. */
const hashIn = (run: Run, kind: string, sourceId: string): unknown => {
  const items = field(field(field(written(run), "classes"), kind), "items");
  return Array.isArray(items)
    ? field(
        items.find((entry: unknown) => field(entry, "sourceId") === sourceId),
        "contentHash",
      )
    : undefined;
};

void test("hashes an item as its JSON with sorted keys, so any key order of the file gives the same plan", async () => {
  const [run, reordered] = await Promise.all([
    plan(MIGRATION),
    plan(reversed(MIGRATION)),
  ]);
  assert.notEqual(
    JSON.stringify(reversed(MIGRATION)),
    JSON.stringify(MIGRATION),
  );
  assert.equal(reordered.stdout, run.stdout);
  assert.equal(
    hashIn(run, "projects", "project-lantern"),
    sha256(
      '{"name":"Lantern","remote":"https://git.example.com/studio/lantern.git","sourceId":"project-lantern"}',
    ),
  );
});

void test("an agent's hash leaves its memory out, and each memory entry has its own", async () => {
  const remembered = {
    ...MIGRATION,
    agents: [
      {
        ...REVIEWER,
        memory: [
          { ...REVIEWER.memory[0], text: "The team merges on Fridays." },
        ],
      },
    ],
  };
  const [run, edited] = await Promise.all([plan(MIGRATION), plan(remembered)]);
  const persona = sha256(
    '{"executor":"codex-cli","instructions":"Review each pull request for correctness.","name":"Reviewer","project":"project-orchard","sourceId":"agent-reviewer"}',
  );
  assert.deepEqual(
    [run, edited].map((plan_) => hashIn(plan_, "agents", "agent-reviewer")),
    [persona, persona],
  );
  assert.deepEqual(
    [run, edited].map((plan_) =>
      hashIn(plan_, "memory", "agent-reviewer/note-1"),
    ),
    [
      sha256(
        '{"createdAt":"2026-10-01T09:00:00Z","sourceId":"note-1","text":"The team merges on green checks."}',
      ),
      sha256(
        '{"createdAt":"2026-10-01T09:00:00Z","sourceId":"note-1","text":"The team merges on Fridays."}',
      ),
    ],
  );
  assert.notEqual(digestOf(edited), digestOf(run));
});

void test("the digest covers a hash of the whole file, the Node's identity and the forecast", async () => {
  const run = await plan(MIGRATION, { held: FULL });
  const result = written(run);
  const body = {
    classes: field(result, "classes"),
    fileHash: field(result, "fileHash"),
    node: field(result, "node"),
    schema: field(result, "schema"),
  };
  assert.equal(body.fileHash, sha256(sortedJson(MIGRATION)));
  assert.deepEqual(keysOf(result), [...Object.keys(body), "digest"].toSorted());
  assert.equal(field(result, "digest"), sha256(sortedJson(body)));
  assert.equal(/[A-Z]{2,4}-\d+[a-z]?\b/u.test(run.stdout), false);
});

void test("prints a plan for a person: a line per class and item, then the digest and the Node", async () => {
  const run = await plan(MIGRATION, { held: FULL, text: true });
  const lines = run.stdout.trimEnd().split("\n");
  assert.equal(run.code, 0);
  assert.deepEqual(
    lines
      .filter((line) => !line.startsWith("\t"))
      .map((line) => line.split("\t")),
    [
      ["projects", "2", "create 0, exists 1, skip 1"],
      ["sessions", "2", "create 0, exists 1, skip 1"],
      ["agents", "1", "create 0, exists 1, skip 0"],
      ["memory", "1", `not importable yet: ${MEMORY_REASON}`],
      ["routines", "1", "create 0, exists 1, skip 0"],
      ["skills", "1", `not importable yet: ${SKILLS_REASON}`],
      ["hosts", "1", "create 0, exists 1, skip 0"],
      [
        "digest",
        String(digestOf(await plan(MIGRATION, { held: FULL }))),
        "Node local",
        NODE_STATUS.instanceId,
      ],
    ],
  );
  assert.match(
    lines[1] ?? "",
    /^\texists\tproject-orchard\tsha256:[0-9a-f]{64}\tproject_01 by source-id$/u,
  );
  const empty = await plan(MIGRATION, { text: true });
  assert.match(
    empty.stdout.split("\n")[1] ?? "",
    /^\tcreate\tproject-orchard\tsha256:[0-9a-f]{64}\tno match found; the Node may still refuse$/u,
  );
});

void test("never asks a person and never reads standard input", async () => {
  const [closed, person] = await Promise.all([
    plan(MIGRATION),
    plan(MIGRATION, { person: true }),
  ]);
  assert.equal(person.code, 0);
  assert.equal(person.stdout, closed.stdout);
  assert.deepEqual([person.asked, person.read], [[], []]);
});

/** A made-up value with the shape of a key; no output may hold it. */
const KEY = "k9".repeat(20);

void test("refuses an invalid file with code 64, naming the item and field, before any Node call", async () => {
  const run = await plan({
    ...MIGRATION,
    projects: [
      MIGRATION.projects[0],
      { ...MIGRATION.projects[1], credential: { secret: KEY } },
    ],
  });
  assert.equal(run.code, 64);
  assert.equal(run.stdout, "");
  assert.deepEqual(run.methods, []);
  assert.equal(run.stderr.includes(KEY), false);
  assert.equal(run.stderr.trimEnd().split("\n").length, 1);
  assert.deepEqual(field(JSON.parse(run.stderr), "error"), {
    code: "invalid_argument",
    message:
      "The file is not a maia.migration/v1 document: projects 1 credential secret invalid value.",
    retryable: false,
  });
});

void test("refuses a file of another version with code 64, naming the version this CLI reads", async () => {
  const run = await plan({ ...MIGRATION, schema: "maia.migration/v2" });
  assert.deepEqual([run.code, run.stdout, run.methods], [64, "", []]);
  assert.deepEqual(field(JSON.parse(run.stderr), "error"), {
    code: "invalid_argument",
    message:
      "The file is of another version of the format: this CLI reads maia.migration/v1.",
    retryable: false,
  });
});

void test("refuses a missing option, a missing file, text that is not JSON and a file over 1 MiB with code 64", async () => {
  const runs = await Promise.all([
    runPlan([]),
    runPlan(["--from", join(tmpdir(), "maia-migrate-absent", "absent.json")]),
    plan(`{"token": "${KEY}"`),
    runPlan([
      "--from",
      join(tmpdir(), "maia-migrate-absent", "absent.json"),
      "extra",
    ]),
    plan(`${JSON.stringify(MIGRATION)}${" ".repeat(1024 * 1024)}`),
  ]);
  assert.deepEqual(
    runs.map(({ code, methods, stdout }) => [code, methods, stdout]),
    runs.map(() => [64, [], ""]),
  );
  assert.equal(
    runs.some(({ stderr }) => stderr.includes(KEY)),
    false,
  );
  assert.match(runs[0]?.stderr ?? "", /Option '--from' is required\./u);
  assert.match(runs[1]?.stderr ?? "", /must name a readable JSON file/u);
  assert.match(
    runs[2]?.stderr ?? "",
    /The migration file is not valid JSON\./u,
  );
  assert.match(runs[4]?.stderr ?? "", /must be at most 1048576 bytes\./u);
});

void test("ends with the Node's refusal and its exit code, and prints no plan", async () => {
  const runs = await Promise.all(
    ["project.list", "receipt.get", "discovery.sessions.list"].map((refuses) =>
      plan(MIGRATION, { held: { refuses } }),
    ),
  );
  assert.deepEqual(
    runs.map(({ code, stderr, stdout }) => [
      code,
      stdout,
      field(field(JSON.parse(stderr), "error"), "code"),
    ]),
    runs.map(() => [69, "", "node_unavailable"]),
  );
});

void test("a file with nothing to read still ends with the Node's own answer to the connection", async () => {
  const refused = Object.assign(new Error("Refused."), {
    remoteError: {
      code: "authentication_failed",
      message: "The Node refused this command's identity.",
      retryable: false,
    },
  });
  const connectors: readonly CliNodeConnector[] = [
    () => Effect.fail(refused),
    () => Effect.fail(new Error("No Node in this test.")),
  ];
  const runs = await Promise.all(
    connectors.map((connector) =>
      plan(
        { origin: MIGRATION.origin, schema: MIGRATION.schema },
        { connector },
      ),
    ),
  );
  assert.deepEqual(
    runs.map(({ code, stderr, stdout }) => [
      code,
      stdout,
      field(field(JSON.parse(stderr), "error"), "code"),
    ]),
    [
      [77, "", "authentication_failed"],
      [69, "", "node_unavailable"],
    ],
  );
});
