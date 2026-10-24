import assert from "node:assert/strict";
import test from "node:test";

import {
  applySessions,
  type CockpitState,
  emptyPortfolioIndex,
} from "@maiaos/client-core/cockpit";

import { overviewStatus } from "./row-text.ts";
import { filteredRows, previewRowsFor, sessionStatusRow } from "./rows.ts";

/** A Session record as the cockpit index holds it. */
type Session = Parameters<typeof applySessions>[1][number];

const session = (
  id: string,
  projectId: string,
  state: Session["state"],
): Session => ({
  createdAt: "2026-10-02T10:00:00.000Z",
  id,
  projectId,
  revision: "1",
  schemaVersion: 4,
  state,
  updatedAt: `2026-10-02T10:00:0${id.slice(-1)}.000Z`,
  workspaceId: "workspace_1",
  workspaceRevision: "1",
});

const state: CockpitState = {
  attention: [
    {
      projectId: "project_a",
      reason: "failed",
      sessionId: "session_3",
      updatedAt: "2026-10-02T10:00:03.000Z",
    },
  ],
  index: applySessions(
    {
      ...emptyPortfolioIndex("local"),
      projects: new Map(
        ["project_a", "project_b"].map((id) => [
          id,
          { id, name: id, revision: "1", workspaceIds: ["c_1"] },
        ]),
      ),
    },
    [
      session("session_1", "project_a", "running"),
      session("session_2", "project_b", "idle"),
      session("session_3", "project_a", "failed"),
    ],
  ),
  partial: false,
  runtimeCoverage: "complete",
  runtimes: new Map(),
  stale: false,
  status: "ready",
  version: 1,
};

const ids = (rows: readonly { readonly sessionId: string }[]) =>
  rows.map((row) => row.sessionId);

void test("a list without a filter holds every Session, newest first", () => {
  assert.deepEqual(ids(filteredRows(state, { q: "" })), [
    "session_3",
    "session_2",
    "session_1",
  ]);
  assert.deepEqual(ids(filteredRows(state, { q: "" }, "project_a")), [
    "session_3",
    "session_1",
  ]);
});

void test("a state filter holds one overview group whole", () => {
  assert.deepEqual(ids(filteredRows(state, { q: "", state: "attention" })), [
    "session_3",
  ]);
  assert.deepEqual(ids(filteredRows(state, { q: "", state: "active" })), [
    "session_1",
  ]);
  assert.deepEqual(ids(filteredRows(state, { q: "", state: "settled" })), [
    "session_2",
  ]);
  assert.deepEqual(
    ids(filteredRows(state, { q: "project_b", state: "settled" })),
    ["session_2"],
  );
});

void test("the rows that fit go to the earlier groups first, at least one each", () => {
  // Ten rows fit; three headings and three first rows leave four.
  assert.deepEqual(previewRowsFor(10, [5, 3, 10]), [5, 1, 1]);
  assert.deepEqual(previewRowsFor(12, [2, 3, 10]), [2, 3, 4]);
  assert.deepEqual(previewRowsFor(4, [5, 0, 10]), [1, 0, 1]);
  assert.deepEqual(previewRowsFor(0, [5, 3]), [1, 1]);
  assert.deepEqual(previewRowsFor(10, [0, 0, 0]), [0, 0, 0]);
});

void test("a Session page reads its status as the lists do: a finished turn is Idle", () => {
  const rested: CockpitState = {
    ...state,
    runtimes: new Map([
      [
        "session_1",
        {
          activity: { declinedRequests: 0, eventCount: 1, idleMilliseconds: 0 },
          health: "idle",
          runtime: "codex-cli",
          runtimeThreadId: "thread_one",
          startedAt: "2026-10-02T09:00:00.000Z",
        },
      ],
    ]),
  };
  const row = sessionStatusRow(rested, "session_1");
  assert.equal(row === undefined ? "" : overviewStatus(row).label, "Idle");
  const failed = sessionStatusRow(
    {
      ...state,
      attention: [
        {
          projectId: "project_a",
          reason: "failed",
          sessionId: "session_3",
          updatedAt: "2026-10-02T10:00:00.000Z",
        },
      ],
    },
    "session_3",
  );
  assert.equal(failed?.reason, "failed");
  assert.equal(sessionStatusRow(state, "missing"), undefined);
});
