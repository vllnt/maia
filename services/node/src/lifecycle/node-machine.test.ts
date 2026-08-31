import assert from "node:assert/strict";

import { test } from "vitest";
import { createActor } from "xstate";

import { describeNodeLifecycle, nodeLifecycleMachine } from "./node-machine.js";

test("models startup, readiness, graceful drain, and stop explicitly", () => {
  const actor = createActor(nodeLifecycleMachine).start();

  assert.equal(describeNodeLifecycle(actor.getSnapshot().value), "stopped");
  actor.send({ type: "start" });
  assert.equal(describeNodeLifecycle(actor.getSnapshot().value), "starting");
  actor.send({ type: "ready" });
  assert.equal(describeNodeLifecycle(actor.getSnapshot().value), "ready");
  actor.send({ type: "stop" });
  assert.equal(describeNodeLifecycle(actor.getSnapshot().value), "draining");
  assert.equal(actor.getSnapshot().matches({ draining: "graceful" }), true);
  actor.send({ type: "stopped" });
  assert.equal(describeNodeLifecycle(actor.getSnapshot().value), "stopped");

  actor.stop();
});

test("rejects invalid transitions and makes repeated stop idempotent", () => {
  const actor = createActor(nodeLifecycleMachine).start();

  actor.send({ type: "ready" });
  assert.equal(describeNodeLifecycle(actor.getSnapshot().value), "stopped");
  actor.send({ type: "force" });
  assert.equal(describeNodeLifecycle(actor.getSnapshot().value), "stopped");
  actor.send({ type: "start" });
  actor.send({ type: "stop" });
  actor.send({ type: "stop" });
  assert.equal(actor.getSnapshot().matches({ draining: "graceful" }), true);
  actor.send({ type: "force" });
  assert.equal(actor.getSnapshot().matches({ draining: "forced" }), true);

  actor.stop();
});

test("has an explicit terminal failure path", () => {
  const actor = createActor(nodeLifecycleMachine).start();

  actor.send({ type: "start" });
  actor.send({ type: "fail" });
  assert.equal(describeNodeLifecycle(actor.getSnapshot().value), "failed");
  assert.equal(actor.getSnapshot().status, "done");
});
