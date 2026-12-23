import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { TERMINAL_COMMANDS } from "../../commands/index.js";
import { makeFakeNode } from "../../testing/fake-node.js";
import { applyAttention, loadPortfolioIndex } from "../portfolio/index.js";

import { searchLauncher } from "./launcher.js";
import { sessionStatusLabel } from "./overview.js";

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
      const empty = searchLauncher(index, { kind: "all" }, { input: "" });
      assert.ok(empty.some((result) => result.kind === "workspace"));
      assert.ok(!empty.some((result) => result.kind === "session"));
      const project = searchLauncher(
        index,
        { kind: "all" },
        { input: "project 3" },
      );
      assert.deepEqual(project[0], {
        detail: "Project · Workspace 1",
        kind: "project",
        projectId: "project_3",
        title: "Project 3",
      });
      const commands = searchLauncher(
        index,
        { kind: "all" },
        { input: ">new" },
      );
      assert.ok(
        commands.length > 0 &&
          commands.every((result) => result.kind === "command"),
      );
      assert.equal(
        commands[0]?.kind === "command" && commands[0].commandId,
        "session.new",
      );
      // Commands that cannot run here stay hidden.
      assert.deepEqual(
        searchLauncher(index, { kind: "all" }, { input: ">archive" }).map(
          (result) => result.kind === "command" && result.commandId,
        ),
        ["session.archive"],
      );
      assert.deepEqual(
        searchLauncher(
          index,
          { kind: "all" },
          { available: (id) => id !== "session.archive", input: ">archive" },
        ),
        [],
      );
      assert.deepEqual(
        searchLauncher(
          index,
          { kind: "all" },
          { available: (id) => id !== "composer.send", input: ">send the" },
        ),
        [],
      );
      // A Session jump stays inside the selected scope.
      const inScope = searchLauncher(
        index,
        { kind: "project", projectId: "project_1" },
        { input: "session_" },
      );
      const sessions = inScope.filter((result) => result.kind === "session");
      assert.deepEqual(
        sessions.map((result) =>
          result.kind === "session" ? result.sessionId : "",
        ),
        ["session_1_0", "session_1_1"],
      );
      assert.equal(
        searchLauncher(index, { kind: "all" }, { input: "zzz-no-match" })
          .length,
        0,
      );
      // Searching never reaches the Node.
      assert.equal(node.calls.length, calls);
    }),
  ));

void test("a Session reads the status the lists show: attention first, then a finished turn as Idle", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 2,
        sessionsPerProject: 2,
        workspaces: 1,
      });
      const loaded = yield* loadPortfolioIndex(node.client, "local");
      const index = applyAttention(loaded, [
        { attention: "stalled", sessionId: "session_1_0" },
      ]);
      const details = searchLauncher(
        index,
        { kind: "project", projectId: "project_1" },
        { input: "session_" },
      ).map((result) => result.detail);
      assert.match(details[0] ?? "", / · Stalled$/u);
      assert.doesNotMatch(details[1] ?? "", /Stalled/u);
      // Two Sessions of one Project read apart by a short ID.
      assert.deepEqual(
        details.map((detail) => detail.split(" · ")[0]),
        ["Session …_1_0", "Session …_1_1"],
      );
      assert.equal(
        sessionStatusLabel({
          health: "idle",
          state: "running",
          turnRunning: false,
        }),
        "Idle",
      );
      assert.equal(sessionStatusLabel({ state: "running" }), "Running");
      assert.equal(
        sessionStatusLabel({ state: "waiting-approval" }),
        "Needs approval",
      );
    }),
  ));

void test("searches the commands a client passes, Desktop's by default", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 1,
        sessionsPerProject: 1,
        workspaces: 1,
      });
      const index = yield* loadPortfolioIndex(node.client, "local");
      const commandIds = (input: string, terminal: boolean) =>
        searchLauncher(
          index,
          { kind: "all" },
          terminal ? { commands: TERMINAL_COMMANDS, input } : { input },
        ).map((result) => result.kind === "command" && result.commandId);
      assert.deepEqual(commandIds(">quit", false), []);
      assert.deepEqual(commandIds(">quit", true), ["app.quit"]);
      assert.ok(commandIds(">session", false).includes("session.new"));
      assert.deepEqual(commandIds(">session", true), []);
    }),
  ));
