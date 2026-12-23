import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { makeFakeNode } from "../../testing/fake-node.js";

import { applyAttention, applySessions } from "./apply.js";
import { loadPortfolioIndex } from "./load.js";

const fixture = {
  projectsPerWorkspace: 3,
  sessionsPerProject: 150,
  workspaces: 2,
};

void test("pages through every list and keeps exact parents", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode(fixture);
      const index = yield* loadPortfolioIndex(node.client, "local");
      assert.equal(index.coverage, "complete");
      assert.equal(index.sessions.size, 900);
      // 900 Sessions take nine whole-Node pages of 100, whatever the
      // number of Projects.
      assert.equal(
        node.calls.filter((call) => call === "session.list").length,
        9,
      );
      assert.deepEqual(index.workspaces.get("container_1")?.projectIds, [
        "project_3",
        "project_4",
        "project_5",
      ]);
      assert.deepEqual(index.projects.get("project_4")?.workspaceIds, [
        "container_1",
      ]);
      // Workspaces and Projects arrive in one index page, not a read each.
      assert.deepEqual(
        node.calls.filter((call) => call.startsWith("container.")),
        ["container.index.list"],
      );
    }),
  ));

void test("150 Workspaces read in full with one index page", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 1,
        sessionsPerProject: 1,
        workspaces: 150,
      });
      const index = yield* loadPortfolioIndex(node.client, "local");
      assert.equal(index.coverage, "complete");
      assert.equal(index.cut, undefined);
      assert.equal(index.workspaces.size, 150);
      assert.equal(index.projects.size, 150);
      assert.equal(index.sessions.size, 150);
      assert.deepEqual(
        node.calls.filter((call) => call.startsWith("container.")),
        ["container.index.list"],
      );
    }),
  ));

void test("a cursor the Node refuses after a change restarts the index read", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 1,
        sessionsPerProject: 0,
        workspaces: 600,
      });
      node.failNext("container.index.list", "storage_conflict", 2);
      const index = yield* loadPortfolioIndex(node.client, "local");
      assert.equal(index.coverage, "complete");
      assert.equal(index.workspaces.size, 600);
      node.failNext("container.index.list", "storage_conflict", 3);
      const error = yield* Effect.flip(
        loadPortfolioIndex(node.client, "local"),
      );
      assert.deepEqual(
        [error.code, error.operation],
        ["storage_conflict", "container.index.list"],
      );
    }),
  ));

void test("Workspaces without Projects count as index rows and stay in the index", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 0,
        sessionsPerProject: 0,
        workspaces: 3,
      });
      const index = yield* loadPortfolioIndex(node.client, "local");
      assert.equal(index.coverage, "complete");
      assert.deepEqual(index.workspaces.get("container_2")?.projectIds, []);
      assert.equal(index.projects.size, 0);
    }),
  ));

void test("a Workspace a page cut continues on the next page", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 300,
        sessionsPerProject: 0,
        workspaces: 3,
      });
      const index = yield* loadPortfolioIndex(node.client, "local");
      assert.equal(index.coverage, "complete");
      assert.equal(index.projects.size, 900);
      assert.equal(index.workspaces.get("container_1")?.projectIds.length, 300);
      assert.equal(
        node.calls.filter((call) => call === "container.index.list").length,
        2,
      );
    }),
  ));

void test("Workspaces past the limit stop the index read and name the cut", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 1,
        sessionsPerProject: 0,
        workspaces: 1200,
      });
      const index = yield* loadPortfolioIndex(node.client, "local");
      assert.deepEqual(index.cut, { kind: "workspaces", limit: 1000 });
      assert.equal(index.workspaces.size, 1000);
      assert.equal(
        node.calls.filter((call) => call === "container.index.list").length,
        3,
      );
      const byProjects = yield* loadPortfolioIndex(node.client, "local", {
        projects: 600,
        sessions: 4000,
        workspaces: 1000,
      });
      assert.deepEqual(byProjects.cut, { kind: "projects", limit: 600 });
      assert.equal(byProjects.projects.size, 600);
    }),
  ));

void test("a late or foreign Session cannot roll back or invent a row", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 1,
        sessionsPerProject: 1,
        workspaces: 1,
      });
      const index = yield* loadPortfolioIndex(node.client, "local");
      const known = index.sessions.get("session_0_0");
      assert.ok(known);
      const newer = applySessions(index, [
        { ...known, revision: "9", state: "running" },
      ]);
      assert.equal(newer.sessions.get(known.id)?.state, "running");
      const late = applySessions(newer, [
        { ...known, revision: "4", state: "failed" },
      ]);
      assert.equal(late, newer);
      const foreign = applySessions(newer, [
        { ...known, id: "session_other", projectId: "project_elsewhere" },
      ]);
      assert.equal(foreign.sessions.has("session_other"), false);
    }),
  ));

void test("a failed read fails the load with a bounded reason", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 1,
        sessionsPerProject: 1,
        workspaces: 1,
      });
      node.failNext("container.index.list", "authorization_failed");
      const error = yield* Effect.flip(
        loadPortfolioIndex(node.client, "local"),
      );
      assert.deepEqual(
        [error.reason, error.operation],
        ["denied", "container.index.list"],
      );
    }),
  ));

void test("the Node's attention value rides on the index and observations replace it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 1,
        sessionsPerProject: 2,
        workspaces: 1,
      });
      const first = node.sessions.get("session_0_1");
      assert.ok(first);
      node.sessions.set(first.id, { ...first, state: "failed" });
      const index = yield* loadPortfolioIndex(node.client, "local");
      // The fake Node seeds Project 0's first Session as failed too.
      assert.deepEqual([...index.attention].toSorted(), [
        ["session_0_0", "failed"],
        ["session_0_1", "failed"],
      ]);
      const cleared = applyAttention(index, [
        { sessionId: "session_0_1" },
        { attention: "settled_unreviewed", sessionId: "session_0_0" },
        { attention: "failed", sessionId: "session_elsewhere" },
      ]);
      assert.deepEqual(
        [...cleared.attention],
        [["session_0_0", "settled_unreviewed"]],
      );
    }),
  ));

void test("a Session of a Project outside the read stays out and marks the index partial", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 1,
        sessionsPerProject: 1,
        workspaces: 1,
      });
      const known = node.sessions.get("session_0_0");
      assert.ok(known);
      node.sessions.set("session_loose", {
        ...known,
        id: "session_loose",
        projectId: "project_loose",
      });
      const index = yield* loadPortfolioIndex(node.client, "local");
      assert.equal(index.sessions.has("session_loose"), false);
      assert.equal(index.sessions.has("session_0_0"), true);
      assert.equal(index.coverage, "truncated");
      // No limit cut this read; the Project came after the Workspace reads.
      assert.equal(index.cut, undefined);
    }),
  ));

void test("the index names the first limit that cut its read", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 2,
        sessionsPerProject: 3,
        workspaces: 3,
      });
      const limits = { projects: 400, sessions: 4000, workspaces: 2 };
      const byWorkspaces = yield* loadPortfolioIndex(
        node.client,
        "local",
        limits,
      );
      assert.equal(byWorkspaces.coverage, "truncated");
      assert.deepEqual(byWorkspaces.cut, { kind: "workspaces", limit: 2 });
      const bySessions = yield* loadPortfolioIndex(node.client, "local", {
        ...limits,
        sessions: 5,
        workspaces: 100,
      });
      assert.deepEqual(bySessions.cut, { kind: "sessions", limit: 5 });
      const whole = yield* loadPortfolioIndex(node.client, "local");
      assert.equal(whole.coverage, "complete");
      assert.equal(whole.cut, undefined);
    }),
  ));
