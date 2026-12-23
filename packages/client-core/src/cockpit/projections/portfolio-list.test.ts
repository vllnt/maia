import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { makeFakeNode } from "../../testing/fake-node.js";
import { loadPortfolioIndex } from "../portfolio/index.js";

import {
  describeRow,
  initialPortfolioList,
  projectPortfolioList,
  reducePortfolioList,
} from "./portfolio-list.js";

void test("filters by scope, state and text and pages newest first", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 2,
        sessionsPerProject: 30,
        workspaces: 2,
      });
      const index = yield* loadPortfolioIndex(node.client, "local");
      const all = projectPortfolioList(index, new Map(), initialPortfolioList);
      assert.deepEqual(
        [all.total, all.pageCount, all.rows.length],
        [120, 3, 50],
      );
      assert.ok(
        (all.rows[0]?.updatedAt ?? "") >= (all.rows.at(-1)?.updatedAt ?? ""),
      );
      const scoped = reducePortfolioList(
        reducePortfolioList(initialPortfolioList, { page: 2, type: "page" }),
        {
          scope: { kind: "workspace", workspaceId: "container_1" },
          type: "scope",
        },
      );
      assert.equal(scoped.page, 0);
      const workspace = projectPortfolioList(index, new Map(), scoped);
      assert.equal(workspace.total, 60);
      assert.ok(
        workspace.rows.every((row) =>
          row.workspaceNames.includes("Workspace 1"),
        ),
      );
      const failed = projectPortfolioList(
        index,
        new Map(),
        reducePortfolioList(initialPortfolioList, {
          state: "failed",
          type: "toggle-state",
        }),
      );
      assert.deepEqual(
        failed.rows.map((row) => row.sessionId),
        ["session_0_0"],
      );
      const text = projectPortfolioList(index, new Map(), {
        ...initialPortfolioList,
        text: "PROJECT 3",
      });
      assert.equal(text.total, 30);
      const beyond = projectPortfolioList(index, new Map(), {
        ...initialPortfolioList,
        page: 99,
      });
      assert.equal(beyond.page, 2);
      const toggledOff = reducePortfolioList(
        reducePortfolioList(initialPortfolioList, {
          state: "idle",
          type: "toggle-state",
        }),
        { state: "idle", type: "toggle-state" },
      );
      assert.deepEqual(toggledOff.states, []);
    }),
  ));

void test("a row carries the Session's title, and text finds a Session by it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 1,
        sessionsPerProject: 2,
        workspaces: 1,
      });
      const index = yield* loadPortfolioIndex(node.client, "local");
      const [first] = index.sessions.values();
      if (first === undefined) throw new Error("No Session.");
      const titled = { ...first, title: "Fix the build" };
      assert.equal(
        describeRow(index, new Map(), titled).title,
        "Fix the build",
      );
      assert.equal(describeRow(index, new Map(), first).title, undefined);
      const sessions = new Map(index.sessions).set(first.id, titled);
      const found = projectPortfolioList({ ...index, sessions }, new Map(), {
        ...initialPortfolioList,
        text: "fix the",
      });
      assert.deepEqual(
        found.rows.map((row) => row.sessionId),
        [first.id],
      );
    }),
  ));
