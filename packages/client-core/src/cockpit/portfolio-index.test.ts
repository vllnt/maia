import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { makeFakeNode } from "../testing/fake-node.js";

import { applySessions, loadPortfolioIndex } from "./portfolio-index.js";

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
      // 150 Sessions per Project take two pages of 100.
      assert.equal(
        node.calls.filter((call) => call === "session.list").length,
        12,
      );
      assert.deepEqual(index.workspaces.get("container_1")?.projectIds, [
        "project_3",
        "project_4",
        "project_5",
      ]);
      assert.deepEqual(index.projects.get("project_4")?.workspaceIds, [
        "container_1",
      ]);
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
      node.failNext("container.show", "authorization_failed");
      const error = yield* Effect.flip(
        loadPortfolioIndex(node.client, "local"),
      );
      assert.deepEqual(
        [error.reason, error.operation],
        ["denied", "container.show"],
      );
    }),
  ));
