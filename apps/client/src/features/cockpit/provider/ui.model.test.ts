import assert from "node:assert/strict";
import test from "node:test";

import {
  type CockpitUiAction,
  initialCockpitUi,
  keyboardContext,
  reduceCockpitUi,
} from "./ui.model.ts";

const run = (actions: readonly CockpitUiAction[]) =>
  actions.reduce(reduceCockpitUi, initialCockpitUi);

const ids = ["session_a", "session_b", "session_c"];

void test("j and k walk the visible list by exact ID", () => {
  const state = run([
    { command: "attention.next", ids, type: "command" },
    { command: "attention.next", ids, type: "command" },
    { command: "attention.previous", ids, type: "command" },
  ]);
  assert.equal(state.selection.selectedId, "session_a");
  assert.equal(state.focusRequest, 3);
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
  const open = run([
    {
      command: "session.stop",
      ids: [],
      sessionId: "session_c",
      type: "command",
    },
  ]);
  assert.deepEqual(open.overlay, {
    action: "stop",
    kind: "lifecycle",
    sessionId: "session_c",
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

void test("the selection follows the visible rows as they change", () => {
  const selected = run([
    { command: "attention.next", ids, type: "command" },
    { command: "attention.next", ids, type: "command" },
    { ids: ["session_a", "session_c"], type: "reconcile" },
  ]);
  assert.equal(selected.selection.selectedId, "session_c");
  const opened = run([
    { command: "launcher.open", ids, type: "command" },
    { sessionId: "session_b", type: "select" },
  ]);
  assert.deepEqual(
    [opened.selection.selectedId, opened.overlay],
    ["session_b", undefined],
  );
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
  assert.match(busy.notice ?? "", /closes when every one settles/u);
  const settled = reduceCockpitUi(
    reduceCockpitUi(busy, { busy: false, type: "creation-busy" }),
    { command: "overlay.close", ids, type: "command" },
  );
  assert.equal(settled.overlay, undefined);
});

void test("the command dock opens New Session with its task text", () => {
  const state = run([
    { overlay: { kind: "new", text: "Fix the login" }, type: "overlay" },
  ]);
  assert.deepEqual(state.overlay, { kind: "new", text: "Fix the login" });
});
