import assert from "node:assert/strict";
import test from "node:test";

import { emptyPortfolioIndex } from "@maiaos/client-core/cockpit";

import {
  type CockpitUiAction,
  initialCockpitUi,
  initialCockpitUiFor,
  keyboardContext,
  reduceCockpitUi,
} from "./ui.model.ts";

const run = (actions: readonly CockpitUiAction[]) =>
  actions.reduce(reduceCockpitUi, initialCockpitUi);

const ids = ["session_a", "session_b", "session_c"];

void test("j, k and Enter triage the visible list by exact ID", () => {
  const state = run([
    { command: "attention.next", ids, type: "command" },
    { command: "attention.next", ids, type: "command" },
    { command: "attention.previous", ids, type: "command" },
    { command: "attention.open", ids, type: "command" },
  ]);
  assert.equal(state.selection.selectedId, "session_a");
  assert.equal(state.focused, "session_a");
  const back = reduceCockpitUi(state, {
    command: "detail.close",
    ids,
    type: "command",
  });
  assert.equal(back.focused, undefined);
});

void test("x asks to stop the exact selected or focused Session", () => {
  const listed = run([
    { command: "attention.next", ids, type: "command" },
    { command: "session.stop", ids, type: "command" },
  ]);
  assert.deepEqual(listed.overlay, {
    action: "stop",
    kind: "lifecycle",
    sessionId: "session_a",
  });
  const archive = run([
    { command: "attention.next", ids, type: "command" },
    { command: "session.archive", ids, type: "command" },
  ]);
  assert.deepEqual(archive.overlay, {
    action: "archive",
    kind: "lifecycle",
    sessionId: "session_a",
  });
  const empty = run([{ command: "session.stop", ids: [], type: "command" }]);
  assert.equal(empty.overlay, undefined);
});

void test("an unavailable command explains itself and changes nothing else", () => {
  const state = run([
    { command: "attention.next", ids, type: "command" },
    {
      command: "session.archive",
      ids,
      type: "command",
      unavailable: "Not on this Node.",
    },
  ]);
  assert.equal(state.notice, "Not on this Node.");
  assert.equal(state.overlay, undefined);
  assert.equal(state.selection.selectedId, "session_a");
});

void test("overlays own the keyboard; editors keep single-key shortcuts out", () => {
  const launcher = run([{ command: "launcher.open", ids, type: "command" }]);
  assert.equal(
    keyboardContext(launcher, {
      editable: true,
      inDialog: true,
      nowhere: true,
    }),
    "overlay",
  );
  assert.equal(
    keyboardContext(initialCockpitUi, {
      editable: true,
      inDialog: false,
      nowhere: true,
    }),
    "editor",
  );
  assert.equal(
    keyboardContext(initialCockpitUi, {
      editable: false,
      inDialog: true,
      nowhere: true,
    }),
    "editor",
  );
  assert.equal(
    keyboardContext(initialCockpitUi, {
      editable: false,
      inDialog: false,
      nowhere: true,
    }),
    "list",
  );
  // A key on a control outside the cockpit never moves its selection.
  assert.equal(
    keyboardContext(initialCockpitUi, {
      editable: false,
      inDialog: false,
      nowhere: false,
    }),
    "editor",
  );
  assert.equal(
    keyboardContext(initialCockpitUi, {
      editable: false,
      inDialog: false,
      nowhere: false,
      surface: "work",
    }),
    "list",
  );
  const closed = reduceCockpitUi(launcher, {
    command: "overlay.close",
    ids,
    type: "command",
  });
  assert.equal(closed.overlay, undefined);
});

void test("switching views clears focus and selection; the list reconciles to new IDs", () => {
  const state = run([
    { command: "attention.next", ids, type: "command" },
    { sessionId: "session_c", type: "focus" },
    { type: "view", view: "portfolio" },
  ]);
  assert.deepEqual(
    [state.view, state.focused, state.selection.selectedId],
    ["portfolio", undefined, undefined],
  );
  const selected = run([
    { command: "attention.next", ids, type: "command" },
    { command: "attention.next", ids, type: "command" },
    { ids: ["session_a", "session_c"], type: "reconcile" },
  ]);
  assert.equal(selected.selection.selectedId, "session_c");
  const scoped = run([
    { action: { page: 3, type: "page" }, type: "list" },
    {
      action: {
        scope: { kind: "project", projectId: "project_1" },
        type: "scope",
      },
      type: "list",
    },
  ]);
  assert.deepEqual(
    [scoped.list.page, scoped.list.scope],
    [0, { kind: "project", projectId: "project_1" }],
  );
});

void test("choosing a launcher result narrows, opens or runs, and closes the launcher", () => {
  const open = run([{ command: "launcher.open", ids, type: "command" }]);
  const scoped = reduceCockpitUi(open, {
    result: {
      detail: "Workspace",
      kind: "workspace",
      title: "Personal",
      workspaceId: "container_1",
    },
    type: "choose",
  });
  assert.deepEqual(
    [scoped.overlay, scoped.view, scoped.list.scope],
    [undefined, "portfolio", { kind: "workspace", workspaceId: "container_1" }],
  );
  const session = reduceCockpitUi(open, {
    result: {
      detail: "Session",
      kind: "session",
      projectId: "project_1",
      sessionId: "session_b",
      title: "session_b",
    },
    type: "choose",
  });
  assert.deepEqual(
    [session.focused, session.overlay],
    ["session_b", undefined],
  );
  const command = reduceCockpitUi(open, {
    result: {
      commandId: "session.new",
      detail: "Command",
      kind: "command",
      title: "New Session",
    },
    type: "choose",
  });
  assert.deepEqual(command.overlay, { kind: "new" });
});

void test("a running batch keeps its sheet: nothing closes or replaces it", () => {
  const busy = run([
    { command: "session.bulkCreate", ids, type: "command" },
    { busy: true, type: "creation-busy" },
    { command: "overlay.close", ids, type: "command" },
    { command: "launcher.open", ids, type: "command" },
    { type: "overlay" },
  ]);
  assert.deepEqual(busy.overlay, { kind: "bulk" });
  assert.match(busy.notice ?? "", /stays open until every item settles/u);
  const settled = reduceCockpitUi(
    reduceCockpitUi(busy, { busy: false, type: "creation-busy" }),
    { command: "overlay.close", ids, type: "command" },
  );
  assert.equal(settled.overlay, undefined);
});

void test("the overview opens first; an All link opens its group and back returns", () => {
  assert.equal(initialCockpitUi.view, "overview");
  const active = run([{ group: "active", type: "show-group" }]);
  assert.deepEqual([active.view, active.group], ["group", "active"]);
  const detail = reduceCockpitUi(active, {
    sessionId: "session_b",
    type: "focus",
  });
  const closed = reduceCockpitUi(detail, {
    command: "detail.close",
    ids,
    type: "command",
  });
  assert.deepEqual([closed.view, closed.focused], ["group", undefined]);
  const overview = reduceCockpitUi(closed, {
    command: "detail.close",
    ids,
    type: "command",
  });
  assert.equal(overview.view, "overview");
});

void test("the command dock opens New Session with its task text", () => {
  const state = run([
    { overlay: { kind: "new", text: "Fix the login" }, type: "overlay" },
  ]);
  assert.deepEqual(state.overlay, { kind: "new", text: "Fix the login" });
});

void test("an empty Node opens on Get started; any Workspace or Session opens on the overview", () => {
  assert.equal(
    initialCockpitUiFor(emptyPortfolioIndex("local")).view,
    "onboarding",
  );
  const withWorkspace = {
    ...emptyPortfolioIndex("local"),
    workspaces: new Map([
      [
        "container_1",
        { id: "container_1", name: "Work", projectIds: [], revision: "1" },
      ],
    ]),
  };
  assert.equal(initialCockpitUiFor(withWorkspace).view, "overview");
  assert.equal(
    reduceCockpitUi(initialCockpitUi, {
      command: "view.onboarding",
      ids: [],
      type: "command",
    }).view,
    "onboarding",
  );
});
