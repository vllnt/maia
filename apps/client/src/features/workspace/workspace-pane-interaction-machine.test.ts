import assert from "node:assert/strict";
import test from "node:test";

import { createActor } from "xstate";

import { paneInteractionMachine } from "./workspace-pane-interaction-machine.ts";

void test("pane interaction commits only after a valid drag preview", () => {
  const actor = createActor(paneInteractionMachine).start();

  actor.send({ type: "dragCommitted" });
  assert.equal(actor.getSnapshot().value, "idle");

  actor.send({
    payload: { sourcePaneId: "pane-1", tabId: "terminal-1" },
    type: "dragStarted",
  });
  assert.equal(actor.getSnapshot().value, "dragging");

  actor.send({
    preview: { placement: "right", targetPaneId: "pane-1" },
    type: "dragPreviewed",
  });
  assert.equal(actor.getSnapshot().value, "previewing");
  assert.deepEqual(actor.getSnapshot().context.preview, {
    placement: "right",
    targetPaneId: "pane-1",
  });

  actor.send({ type: "dragExited" });
  assert.equal(actor.getSnapshot().value, "dragging");
  assert.equal(actor.getSnapshot().context.preview, undefined);
  actor.send({
    preview: { placement: "right", targetPaneId: "pane-1" },
    type: "dragPreviewed",
  });

  actor.send({ type: "dragCommitted" });
  assert.equal(actor.getSnapshot().value, "idle");
  assert.equal(actor.getSnapshot().context.activeDrag, undefined);
  actor.stop();
});

void test("resize and drag lifecycles cannot overlap", () => {
  const actor = createActor(paneInteractionMachine).start();
  actor.send({
    resize: {
      position: 200,
      splitId: "split-1",
      totalSize: 800,
      unit: "fraction",
    },
    type: "resizeStarted",
  });
  actor.send({
    payload: { sourcePaneId: "pane-1", tabId: "agent" },
    type: "dragStarted",
  });

  assert.equal(actor.getSnapshot().value, "resizing");
  assert.equal(actor.getSnapshot().context.activeResize?.splitId, "split-1");
  actor.send({ position: 240, type: "resizeMoved" });
  assert.equal(actor.getSnapshot().context.activeResize?.position, 240);
  actor.send({ type: "resizeCommitted" });
  assert.equal(actor.getSnapshot().value, "idle");
  actor.stop();
});
