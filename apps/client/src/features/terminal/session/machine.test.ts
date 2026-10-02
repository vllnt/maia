import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import {
  makeTerminalSessionLifecycle,
  type TerminalSessionViewEvent,
  type TerminalSessionViewState,
  transitionTerminalSession,
} from "./machine.ts";

/** A fresh lifecycle that has received `events`, and the state after each. */
const after = (
  ...events: TerminalSessionViewEvent["type"][]
): readonly TerminalSessionViewState[] =>
  Effect.runSync(
    Effect.flatMap(makeTerminalSessionLifecycle, (lifecycle) =>
      Effect.forEach(events, (type) => lifecycle.send({ type })),
    ),
  );

const last = (states: readonly TerminalSessionViewState[]) => states.at(-1);

void test("terminal interaction lifecycle fails closed across offline and stale states", () => {
  assert.deepEqual(
    after(
      "connect",
      "connected",
      "controllerRequested",
      "controlReady",
      "markStale",
      "retry",
      "goOffline",
    ),
    [
      "connecting",
      "observing",
      "controlPending",
      "controlled",
      "stale",
      "connecting",
      "offline",
    ],
  );
});

void test("controller denial never grants input authority", () => {
  assert.equal(
    last(after("connect", "connected", "controllerRequested", "controlDenied")),
    "denied",
  );
});

void test("a denied controller request can be requested again without reconnecting", () => {
  assert.deepEqual(
    after(
      "connect",
      "connected",
      "controllerRequested",
      "controlDenied",
      "controllerRequested",
    ).slice(-2),
    ["denied", "controlPending"],
  );
});

void test("detaching during connection leaves no stuck lifecycle", () => {
  assert.deepEqual(after("connect", "disconnect", "connect"), [
    "connecting",
    "disconnected",
    "connecting",
  ]);
});

void test("initial unavailable and exited projections use legal reconnectable states", () => {
  assert.equal(last(after("connect", "controlDenied")), "denied");
  assert.deepEqual(after("connect", "exit", "disconnect", "connect"), [
    "connecting",
    "exited",
    "disconnected",
    "connecting",
  ]);
});

void test("stale connection callbacks and denied-session exit events have legal fail-closed transitions", () => {
  assert.equal(last(after("connect", "markStale")), "stale");
  assert.equal(last(after("connect", "controlDenied", "exit")), "exited");
});

void test("a lifecycle starts disconnected and ignores every event its state does not list", () => {
  assert.equal(
    Effect.runSync(
      Effect.flatMap(
        makeTerminalSessionLifecycle,
        (lifecycle) => lifecycle.state,
      ),
    ),
    "disconnected",
  );
  assert.deepEqual(after("connected", "controlReady", "retry", "exit"), [
    "disconnected",
    "disconnected",
    "disconnected",
    "disconnected",
  ]);
  assert.equal(
    last(after("connect", "connected", "controlReady")),
    "observing",
  );
  assert.equal(
    transitionTerminalSession("exited", { type: "connect" }),
    "exited",
  );
});
