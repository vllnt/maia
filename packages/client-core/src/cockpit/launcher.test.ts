import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { makeFakeNode } from "../testing/fake-node.js";

import { searchLauncher } from "./launcher.js";
import { loadPortfolioIndex } from "./portfolio-index.js";

void test("ranks commands, scopes, Projects and in-scope Sessions by exact ID", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 2,
        sessionsPerProject: 2,
        workspaces: 2,
      });
      const index = yield* loadPortfolioIndex(node.client, "local");
      const calls = node.calls.length;
      const empty = searchLauncher(index, { kind: "all" }, "");
      assert.ok(empty.some((result) => result.kind === "workspace"));
      assert.ok(!empty.some((result) => result.kind === "session"));
      const project = searchLauncher(index, { kind: "all" }, "project 3");
      assert.deepEqual(project[0], {
        detail: "Project · Workspace 1",
        kind: "project",
        projectId: "project_3",
        title: "Project 3",
      });
      const commands = searchLauncher(index, { kind: "all" }, ">new");
      assert.ok(
        commands.length > 0 &&
          commands.every((result) => result.kind === "command"),
      );
      assert.equal(
        commands[0]?.kind === "command" && commands[0].commandId,
        "session.new",
      );
      const archive = searchLauncher(index, { kind: "all" }, ">archive")[0];
      assert.ok(
        archive?.kind === "command" && archive.unavailable !== undefined,
      );
      // A Session jump stays inside the selected scope.
      const inScope = searchLauncher(
        index,
        { kind: "project", projectId: "project_1" },
        "session_",
      );
      const sessions = inScope.filter((result) => result.kind === "session");
      assert.deepEqual(
        sessions.map((result) => result.title),
        ["session_1_0", "session_1_1"],
      );
      assert.equal(
        searchLauncher(index, { kind: "all" }, "zzz-no-match").length,
        0,
      );
      // Searching never reaches the Node.
      assert.equal(node.calls.length, calls);
    }),
  ));
