import assert from "node:assert/strict";
import test from "node:test";

import type { Session } from "@maiaos/sdk";

import { deriveAttention, type SessionRuntime } from "../portfolio/index.js";
import { applySessions, emptyPortfolioIndex } from "../portfolio/index.js";

import { projectOverview } from "./overview.js";
import { initialPortfolioList, reducePortfolioList } from "./portfolio-list.js";

const session = (
  id: string,
  state: Session["state"],
  { minute, projectId = "project_api" }: { minute: number; projectId?: string },
): Session => ({
  createdAt: "2026-10-02T09:00:00.000Z",
  id,
  projectId,
  revision: "2",
  schemaVersion: 4,
  state,
  updatedAt: `2026-10-02T10:${String(minute).padStart(2, "0")}:00.000Z`,
  workspaceId: "workspace_one",
  workspaceRevision: "1",
});

const stalled: SessionRuntime = {
  activity: { declinedRequests: 0, eventCount: 1, idleMilliseconds: 500_000 },
  health: "stalled",
  runtime: "codex-cli",
  runtimeThreadId: "thread_one",
  startedAt: "2026-10-02T09:00:00.000Z",
};

const index = applySessions(
  {
    ...emptyPortfolioIndex("local"),
    projects: new Map([
      [
        "project_api",
        {
          id: "project_api",
          name: "API",
          revision: "1",
          workspaceIds: ["workspace_one"],
        },
      ],
      [
        "project_docs",
        {
          id: "project_docs",
          name: "Docs",
          revision: "1",
          workspaceIds: ["workspace_one"],
        },
      ],
    ]),
  },
  [
    session("session_failed", "failed", { minute: 1 }),
    session("session_approval", "waiting-approval", { minute: 2 }),
    session("session_stalled", "running", { minute: 3 }),
    session("session_running", "running", { minute: 4 }),
    session("session_starting", "starting", {
      minute: 5,
      projectId: "project_docs",
    }),
    session("session_idle", "idle", { minute: 6 }),
    session("session_stopped", "stopped", {
      minute: 7,
      projectId: "project_docs",
    }),
  ],
);
const runtimes = new Map([["session_stalled", stalled]]);
const attention = deriveAttention(
  index.sessions.values(),
  new Map([
    ["session_failed", "failed"],
    ["session_approval", "approval_pending"],
    ["session_stalled", "stalled"],
  ] as const),
);

const input = { attention, index, runtimes };

const ids = (overview: ReturnType<typeof projectOverview>) =>
  overview.groups.map((group) => [
    group.id,
    group.total,
    group.rows.map((row) => row.sessionId),
  ]);

void test("groups every Session once: attention by urgency, the rest newest first", () => {
  const overview = projectOverview({ ...input, list: initialPortfolioList });
  assert.equal(overview.total, 7);
  assert.deepEqual(ids(overview), [
    ["attention", 3, ["session_approval", "session_failed", "session_stalled"]],
    ["active", 2, ["session_starting", "session_running"]],
    ["settled", 2, ["session_stopped", "session_idle"]],
  ]);
  assert.deepEqual(
    overview.groups[0]?.rows.map((row) => row.reason),
    ["approval_pending", "failed", "stalled"],
  );
});

void test("bounds each group's rows but keeps its full total", () => {
  const overview = projectOverview({
    ...input,
    list: initialPortfolioList,
    previewRows: 1,
  });
  assert.deepEqual(ids(overview), [
    ["attention", 3, ["session_approval"]],
    ["active", 2, ["session_starting"]],
    ["settled", 2, ["session_stopped"]],
  ]);
});

void test("applies the list scope and text to every group", () => {
  const documentation = reducePortfolioList(initialPortfolioList, {
    scope: { kind: "project", projectId: "project_docs" },
    type: "scope",
  });
  assert.deepEqual(ids(projectOverview({ ...input, list: documentation })), [
    ["attention", 0, []],
    ["active", 1, ["session_starting"]],
    ["settled", 1, ["session_stopped"]],
  ]);
  const text = reducePortfolioList(initialPortfolioList, {
    text: "Stopped",
    type: "text",
  });
  assert.equal(projectOverview({ ...input, list: text }).total, 1);
});

void test("an unbounded preview lists exactly the rows each total counts", () => {
  const overview = projectOverview({
    ...input,
    list: initialPortfolioList,
    previewRows: Number.POSITIVE_INFINITY,
  });
  assert.ok(
    overview.groups.every((group) => group.rows.length === group.total),
  );
  assert.equal(
    new Set(
      overview.groups.flatMap((group) =>
        group.rows.map((row) => row.sessionId),
      ),
    ).size,
    overview.total,
  );
});

void test("a running Session whose runtime reports no turn rests; one with a turn works", () => {
  const idleRuntime: SessionRuntime = { ...stalled, health: "idle" };
  const busyRuntime: SessionRuntime = {
    ...stalled,
    health: "working",
    turn: {
      elapsedMilliseconds: 1000,
      runtimeTurnId: "runtime_turn_one",
      startedAt: "2026-10-02T09:59:00.000Z",
      turnId: "turn_one",
    },
  };
  const overview = projectOverview({
    ...input,
    list: initialPortfolioList,
    previewRows: Number.POSITIVE_INFINITY,
    runtimes: new Map([
      ["session_running", idleRuntime],
      ["session_stalled", stalled],
      ["session_starting", busyRuntime],
    ]),
  });
  assert.deepEqual(ids(overview), [
    ["attention", 3, ["session_approval", "session_failed", "session_stalled"]],
    ["active", 1, ["session_starting"]],
    ["settled", 3, ["session_stopped", "session_idle", "session_running"]],
  ]);
});
