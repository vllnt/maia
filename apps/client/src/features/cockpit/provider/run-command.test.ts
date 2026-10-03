import assert from "node:assert/strict";
import test from "node:test";

import type { AppRoute } from "@maiaos/client-core/navigation";

import {
  commandAvailable,
  type CommandTargets,
  type PageKeys,
  runCommand,
} from "./run-command.ts";
import type { CockpitUiAction } from "./ui.model.ts";

const targets = (keys: PageKeys, selectedId: string) => {
  const actions: CockpitUiAction[] = [];
  const routes: AppRoute[] = [];
  const value: CommandTargets = {
    controls: { current: undefined },
    dictation: { current: undefined },
    dispatch: (action) => {
      actions.push(action);
    },
    keys,
    navigate: {
      back: () => {
        routes.push({ name: "home" });
      },
      forward: () => {
        routes.push({ name: "home" });
      },
      go: (route) => {
        routes.push(route);
      },
    },
    selectedId,
  };
  return { actions, routes, value };
};

void test("Session commands act only on Session rows the open page shows", () => {
  const nodes = targets(
    { ids: ["node_local"], route: { name: "nodes" } },
    "node_local",
  );
  assert.equal(commandAvailable(nodes.value, "attention.open"), false);
  assert.equal(commandAvailable(nodes.value, "session.stop"), false);
  runCommand(nodes.value, "attention.open");
  runCommand(nodes.value, "session.stop");
  assert.deepEqual(nodes.routes, []);
  assert.deepEqual(nodes.actions, []);

  // A selection left from another page is not on this one.
  const settings = targets(
    { ids: [], route: { name: "settings" } },
    "session_1_0",
  );
  assert.equal(commandAvailable(settings.value, "attention.open"), false);
  assert.equal(commandAvailable(settings.value, "session.stop"), false);

  const sessions = targets(
    { ids: ["session_1_0"], route: { name: "sessions" }, sessionRows: true },
    "session_1_0",
  );
  assert.equal(commandAvailable(sessions.value, "session.stop"), true);
  runCommand(sessions.value, "attention.open");
  assert.deepEqual(sessions.routes, [
    { name: "session", sessionId: "session_1_0" },
  ]);

  // A page that opens its own rows keeps Enter, without Session commands.
  const opened: string[] = [];
  const projects = targets(
    {
      ids: ["project_1"],
      open: (id) => {
        opened.push(id);
      },
      route: { name: "workspace", workspaceId: "workspace_1" },
    },
    "project_1",
  );
  assert.equal(commandAvailable(projects.value, "session.stop"), false);
  runCommand(projects.value, "attention.open");
  assert.deepEqual(opened, ["project_1"]);
});
