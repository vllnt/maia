import assert from "node:assert/strict";
import test from "node:test";

import { createActor } from "xstate";

import { terminalSessionMachine } from "./terminal-session-machine.ts";

void test("terminal interaction lifecycle fails closed across offline and stale states", () => {
  const actor = createActor(terminalSessionMachine).start();
  actor.send({ type: "connect" });
  actor.send({ type: "connected" });
  assert.equal(actor.getSnapshot().value, "observing");
  actor.send({ type: "controllerRequested" });
  actor.send({ type: "controlReady" });
  assert.equal(actor.getSnapshot().value, "controlled");
  actor.send({ type: "markStale" });
  assert.equal(actor.getSnapshot().value, "stale");
  actor.send({ type: "retry" });
  assert.equal(actor.getSnapshot().value, "connecting");
  actor.send({ type: "goOffline" });
  assert.equal(actor.getSnapshot().value, "offline");
  actor.stop();
});

void test("controller denial never grants input authority", () => {
  const actor = createActor(terminalSessionMachine).start();
  actor.send({ type: "connect" });
  actor.send({ type: "connected" });
  actor.send({ type: "controllerRequested" });
  actor.send({ type: "controlDenied" });
  assert.equal(actor.getSnapshot().value, "denied");
  actor.stop();
});

void test("a denied controller request can be requested again without reconnecting", () => {
  const actor = createActor(terminalSessionMachine).start();
  actor.send({ type: "connect" });
  actor.send({ type: "connected" });
  actor.send({ type: "controllerRequested" });
  actor.send({ type: "controlDenied" });
  assert.equal(actor.getSnapshot().value, "denied");
  actor.send({ type: "controllerRequested" });
  assert.equal(actor.getSnapshot().value, "controlPending");
  actor.stop();
});

void test("detaching during connection leaves no stuck lifecycle", () => {
  const actor = createActor(terminalSessionMachine).start();
  actor.send({ type: "connect" });
  assert.equal(actor.getSnapshot().value, "connecting");
  actor.send({ type: "disconnect" });
  assert.equal(actor.getSnapshot().value, "disconnected");
  actor.send({ type: "connect" });
  assert.equal(actor.getSnapshot().value, "connecting");
  actor.stop();
});

void test("initial unavailable and exited projections use legal reconnectable states", () => {
  const unavailable = createActor(terminalSessionMachine).start();
  unavailable.send({ type: "connect" });
  unavailable.send({ type: "controlDenied" });
  assert.equal(unavailable.getSnapshot().value, "denied");
  unavailable.stop();

  const exited = createActor(terminalSessionMachine).start();
  exited.send({ type: "connect" });
  exited.send({ type: "exit" });
  assert.equal(exited.getSnapshot().value, "exited");
  exited.send({ type: "disconnect" });
  exited.send({ type: "connect" });
  assert.equal(exited.getSnapshot().value, "connecting");
  exited.stop();
});

void test("stale connection callbacks and denied-session exit events have legal fail-closed transitions", () => {
  const connecting = createActor(terminalSessionMachine).start();
  connecting.send({ type: "connect" });
  connecting.send({ type: "markStale" });
  assert.equal(connecting.getSnapshot().value, "stale");
  connecting.stop();

  const denied = createActor(terminalSessionMachine).start();
  denied.send({ type: "connect" });
  denied.send({ type: "controlDenied" });
  denied.send({ type: "exit" });
  assert.equal(denied.getSnapshot().value, "exited");
  denied.stop();
});
