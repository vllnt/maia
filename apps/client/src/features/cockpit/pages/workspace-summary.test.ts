import assert from "node:assert/strict";
import test from "node:test";

import {
  applySessions,
  type CockpitState,
  emptyPortfolioIndex,
} from "@maiaos/client-core/cockpit";

import {
  projectStatus,
  summarizeProjects,
  workspaceTotals,
} from "./workspace-summary.ts";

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
  updatedAt: "2026-10-02T10:00:00.000Z",
  workspaceId: "workspace_1",
  workspaceRevision: "1",
});

const base = emptyPortfolioIndex("local");

const state: CockpitState = {
  attention: [
    {
      projectId: "project_b",
      reason: "failed",
      sessionId: "session_3",
      updatedAt: "2026-10-02T10:00:00.000Z",
    },
  ],
  index: applySessions(
    {
      ...base,
      projects: new Map([
        [
          "project_a",
          {
            id: "project_a",
            name: "web",
            revision: "1",
            workspaceIds: ["c_1"],
          },
        ],
        [
          "project_b",
          {
            id: "project_b",
            name: "api",
            revision: "1",
            workspaceIds: ["c_1"],
          },
        ],
        [
          "project_c",
          {
            id: "project_c",
            name: "docs",
            revision: "1",
            workspaceIds: ["c_1"],
          },
        ],
      ]),
      workspaces: new Map([
        [
          "c_1",
          {
            id: "c_1",
            name: "Studio",
            projectIds: ["project_a", "project_b", "project_c"],
            revision: "1",
          },
        ],
      ]),
    },
    [
      session("session_1", "project_a", "running"),
      session("session_2", "project_a", "idle"),
      session("session_3", "project_b", "failed"),
    ],
  ),
  partial: false,
  runtimeCoverage: "complete",
  runtimes: new Map(),
  stale: false,
  status: "ready",
  version: 1,
};

void test("each Project counts its Sessions, by name", () => {
  const projects = summarizeProjects(state, "c_1");
  assert.deepEqual(
    projects.map((project) => [
      project.name,
      project.sessions,
      project.running,
      project.attention,
    ]),
    [
      ["api", 1, 0, 1],
      ["docs", 0, 0, 0],
      ["web", 2, 1, 0],
    ],
  );
  assert.deepEqual(workspaceTotals(projects), {
    attention: 1,
    running: 1,
    sessions: 3,
  });
  assert.deepEqual(summarizeProjects(state, "missing"), []);
});

void test("a Project row says what needs a person first, then what runs", () => {
  const [api, documentation, web] = summarizeProjects(state, "c_1");
  assert.deepEqual(api === undefined ? undefined : projectStatus(api), {
    label: "1 needs attention",
    tone: "warning",
  });
  assert.deepEqual(
    documentation === undefined ? undefined : projectStatus(documentation),
    {
      label: "No Sessions",
      tone: "neutral",
    },
  );
  assert.deepEqual(web === undefined ? undefined : projectStatus(web), {
    label: "1 running",
    tone: "positive",
  });
});

void test("a running Session whose turn finished rests, as on Home", () => {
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
  const web = summarizeProjects(rested, "c_1").find(
    (project) => project.name === "web",
  );
  assert.equal(web?.running, 0);
  assert.equal(web?.sessions, 2);
});
