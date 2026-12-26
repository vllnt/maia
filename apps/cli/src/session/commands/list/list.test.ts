import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import type { CliIo } from "../../../index.js";
import { makeTestCli } from "../../../testing/cli.js";
import {
  absentNodeConnector,
  NO_REMOTE_NODES,
  scriptedDependencies,
} from "../../../testing/scripted-node.js";
import { formatMergedSessions, formatSessionList } from "../../output/index.js";
import { session } from "../testing/sessions.js";

void test("the session list shows each Session's labels and last change", () => {
  const text = formatSessionList({
    items: [{ ...session, labels: { lane: "e1", owner: "ci-bot" } }, session],
    method: "session.list",
  });
  assert.match(text, /LABELS +LAST ACTIVE\n/u);
  assert.match(text, /lane=e1,owner=ci-bot +2026-08-10T08:00:00\.000Z\n/u);
});

void test("a settled list ends each row with its reason, after the status", () => {
  const settled = {
    ...session,
    settledReason: "idle",
    status: "done",
  } as const;
  const text = formatSessionList({ items: [settled], method: "session.list" });
  assert.match(text, /STATUS .*LAST ACTIVE +SETTLED\n/u);
  assert.match(text, /done .*2026-08-10T08:00:00\.000Z +idle\n/u);
  const merged = formatMergedSessions({
    result: {
      items: [{ ...settled, node: "local" }],
      method: "session.list",
      nodes: [{ node: "local", reachability: "reachable" }],
    },
  });
  assert.match(merged, /LAST ACTIVE +SETTLED\n/u);
  assert.match(merged, /done .*2026-08-10T08:00:00\.000Z +idle\n/u);
});

const runList = async (argv: readonly string[]) => {
  const calls: unknown[] = [];
  const out: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    ...NO_REMOTE_NODES,
    listSessions: (input) =>
      Effect.sync(() => {
        calls.push(input);
        return {
          ok: true as const,
          value: {
            attention: [
              { attention: "failed" as const, sessionId: "session_01" },
            ],
            items: [
              { ...session, state: "failed" as const },
              { ...session, id: "session_02" },
            ],
            method: "session.list" as const,
          },
        };
      }),
  });
  const io: CliIo = {
    stderr: (text) => out.push(text),
    stdout: (text) => out.push(text),
  };
  const code = await makeTestCli(dependencies)(argv, "0.0.0", io);
  return { calls, code, output: out.join("") };
};

void test("session list --label sends every label and refuses a malformed or comma-joined one", async () => {
  const labeled = await runList([
    "session",
    "list",
    "--all",
    "--label",
    "owner=ana",
    "--label",
    "lane=main",
  ]);
  assert.equal(labeled.code, 0);
  assert.deepEqual(labeled.calls, [
    {
      afterCursor: "0",
      labels: { lane: "main", owner: "ana" },
      limit: 20,
    },
  ]);
  const refusals = await Promise.all(
    [
      ["--label", "owner"],
      ["--label", "owner=a,lane=b"],
    ].map((extra) => runList(["session", "list", "--all", ...extra])),
  );
  assert.deepEqual(
    refusals.map(({ calls, code }) => [code, calls.length]),
    [
      [64, 0],
      [64, 0],
    ],
  );
});

void test("session list --parent sends the parent's ID, alone or with a Project, and refuses a missing one", async () => {
  const children = await runList([
    "session",
    "list",
    "--all",
    "--parent",
    "session_parent",
  ]);
  assert.equal(children.code, 0);
  assert.deepEqual(children.calls, [
    {
      afterCursor: "0",
      limit: 20,
      parentSessionId: "session_parent",
    },
  ]);
  const scoped = await runList([
    "session",
    "list",
    "--project",
    "project_01",
    "--parent",
    "session_parent",
  ]);
  assert.deepEqual(scoped.calls, [
    {
      afterCursor: "0",
      limit: 20,
      parentSessionId: "session_parent",
      projectId: "project_01",
    },
  ]);
  const plain = await runList(["session", "list", "--all"]);
  assert.deepEqual(plain.calls, [{ afterCursor: "0", limit: 20 }]);
  const missing = await runList(["session", "list", "--all", "--parent"]);
  assert.deepEqual([missing.code, missing.calls.length], [64, 0]);
});

void test("session list --settled sends the filter and the idle time, and refuses an idle time without it", async () => {
  const settled = await runList([
    "session",
    "list",
    "--all",
    "--settled",
    "--idle-for",
    "2h",
  ]);
  assert.equal(settled.code, 0);
  assert.deepEqual(settled.calls, [
    {
      afterCursor: "0",
      idleForSeconds: 7200,
      limit: 20,
      settled: true,
    },
  ]);
  const plain = await runList(["session", "list", "--all", "--settled"]);
  assert.deepEqual(plain.calls, [
    { afterCursor: "0", limit: 20, settled: true },
  ]);
  const refusals = await Promise.all(
    [
      ["--idle-for", "2h"],
      ["--settled", "--idle-for", "soon"],
      ["--settled", "--idle-for", "721h"],
    ].map((extra) => runList(["session", "list", "--all", ...extra])),
  );
  assert.deepEqual(
    refusals.map(({ calls, code }) => [code, calls.length]),
    [
      [64, 0],
      [64, 0],
      [64, 0],
    ],
  );
});

void test("session list --all filters the whole Node by state and attention and prints the attention column", async () => {
  const all = await runList([
    "session",
    "list",
    "--all",
    "--state",
    "failed,running",
    "--attention",
    "--limit",
    "20",
  ]);
  assert.equal(all.code, 0);
  assert.deepEqual(all.calls, [
    {
      afterCursor: "0",
      attention: true,
      limit: 20,
      states: ["failed", "running"],
    },
  ]);
  assert.equal(
    all.output,
    "SESSION     STATE   ACTIVITY  STATUS  WORKSPACE     ATTENTION  CONTAINMENT  TITLE  LABELS  LAST ACTIVE\nsession_01  failed  -         -       workspace_01  failed     -            -      -       2026-08-10T08:00:00.000Z\nsession_02  idle    -         -       workspace_01  -          -            -      -       2026-08-10T08:00:00.000Z\n",
  );
  const project = await runList(["session", "list", "--project", "project_01"]);
  assert.deepEqual(project.calls, [
    {
      afterCursor: "0",
      limit: 20,
      projectId: "project_01",
    },
  ]);
  const ambiguous = await Promise.all(
    [
      ["session", "list"],
      ["session", "list", "--all", "--project", "project_01"],
    ].map((argv) => runList(argv)),
  );
  assert.deepEqual(
    ambiguous.map((result) => [result.code, result.calls.length]),
    [
      [64, 0],
      [64, 0],
    ],
  );
});

const heldTask = (index: number) => ({
  claimedAt: `2026-08-10T08:0${String(index)}:00.000Z`,
  id: `task_0${String(index)}`,
  leaseExpiresAt: `2026-08-10T08:1${String(index)}:00.000Z`,
  state: "claimed" as const,
  title: `Task ${String(index)}`,
});
/** Sessions holding 0, 1 and 3 board tasks, the third with 2 more than listed. */
const holders = [
  { ...session, heldTaskCount: 0, heldTasks: [] },
  { ...session, heldTaskCount: 1, heldTasks: [heldTask(1)], id: "session_02" },
  {
    ...session,
    heldTaskCount: 5,
    heldTasks: [heldTask(4), heldTask(3), heldTask(2)],
    id: "session_03",
  },
];

const runHeld = async (argv: readonly string[]) => {
  const out: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    ...NO_REMOTE_NODES,
    listSessions: () =>
      Effect.succeed({
        ok: true as const,
        value: { items: holders, method: "session.list" as const },
      }),
    showSession: (sessionId) =>
      Effect.succeed({
        ok: true as const,
        value: {
          method: "session.show" as const,
          session: holders.find((held) => held.id === sessionId) ?? session,
        },
      }),
  });
  const code = await makeTestCli(dependencies)(argv, "0.0.0", {
    stderr: (text) => out.push(text),
    stdout: (text) => out.push(text),
  });
  return { code, output: out.join("") };
};

void test("session list --project and session show print the board tasks each Session holds", async () => {
  const listed = await runHeld(["session", "list", "--project", "project_01"]);
  assert.equal(listed.code, 0);
  assert.equal(
    listed.output,
    [
      "SESSION     STATE  ACTIVITY  STATUS  WORKSPACE     ATTENTION  CONTAINMENT  TITLE  LABELS  LAST ACTIVE               HELD",
      "session_01  idle   -         -       workspace_01  -          -            -      -       2026-08-10T08:00:00.000Z  0",
      "session_02  idle   -         -       workspace_01  -          -            -      -       2026-08-10T08:00:00.000Z  1",
      "session_03  idle   -         -       workspace_01  -          -            -      -       2026-08-10T08:00:00.000Z  5",
      "",
      "SESSION     HELD TASK  STATE    CLAIMED                   LEASE UNTIL               TITLE",
      "session_02  task_01    claimed  2026-08-10T08:01:00.000Z  2026-08-10T08:11:00.000Z  Task 1",
      "session_03  task_04    claimed  2026-08-10T08:04:00.000Z  2026-08-10T08:14:00.000Z  Task 4",
      "session_03  task_03    claimed  2026-08-10T08:03:00.000Z  2026-08-10T08:13:00.000Z  Task 3",
      "session_03  task_02    claimed  2026-08-10T08:02:00.000Z  2026-08-10T08:12:00.000Z  Task 2",
      "more held by session_03: maia board tasks list --session session_03",
      "",
    ].join("\n"),
  );
  const none = await runHeld(["session", "show", "session_01"]);
  assert.match(none.output, /held-tasks:\s+0\n/u);
  assert.doesNotMatch(none.output, /HELD TASK|more held/u);
  const one = await runHeld(["session", "show", "session_02"]);
  assert.match(
    one.output,
    /held-tasks:\s+1\nSESSION {5}HELD TASK {2}STATE {4}CLAIMED {19}LEASE UNTIL {15}TITLE\nsession_02 {2}task_01 {4}claimed {2}2026-08-10T08:01:00\.000Z {2}2026-08-10T08:11:00\.000Z {2}Task 1\n/u,
  );
  const three = await runHeld(["session", "show", "session_03"]);
  assert.match(three.output, /held-tasks:\s+5\n/u);
  assert.deepEqual(three.output.match(/task_0\d/gu), [
    "task_04",
    "task_03",
    "task_02",
  ]);
  assert.match(
    three.output,
    /more held by session_03: maia board tasks list --session session_03\n/u,
  );
  const json = await Promise.all([
    runHeld(["--json", "session", "list", "--project", "project_01"]),
    runHeld(["--json", "session", "show", "session_03"]),
  ]);
  assert.deepEqual(
    json.map(({ code, output }) => [code, JSON.parse(output) as unknown]),
    [
      [
        0,
        {
          ok: true,
          result: {
            command: "session.list",
            result: { items: holders, method: "session.list" },
          },
        },
      ],
      [
        0,
        {
          ok: true,
          result: {
            command: "session.show",
            result: { method: "session.show", session: holders[2] },
          },
        },
      ],
    ],
  );
});
