import assert from "node:assert/strict";
import test from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  TURN_INTERRUPT_DEADLINE_MS,
  TURN_STOP_TEARDOWN_MS,
  TURN_STOP_WINDOW_MS,
} from "@maiaos/protocol";

import {
  bridgeDeadlineMs,
  HARNESS_CHANGE_DEADLINE_MS,
  LOGIN_COMPLETE_DEADLINE_MS,
  requestDeadlineMs,
  SNAPSHOT_DEADLINE_MS,
  TERMINAL_WAIT_DEADLINE_MS,
  USAGE_DEADLINE_MS,
} from "./deadlines.js";

const envelope = (method: string) => ({
  kind: "request" as const,
  messageId: "request_deadline",
  payload: { method, parameters: {} },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

const HASHING = [
  "connection.detect",
  "connection.executors.list",
  "connection.executors.show",
  "connection.login.start",
  "connection.system.confirm",
  "connection.system.preview",
  "discovery.sessions.list",
  "harness.install.preview",
  "harness.update.preview",
  "integration.apply.claude-code",
  "integration.apply.codex",
  "integration.plan.claude-code",
  "integration.plan.codex",
  "session.adopt.confirm",
  "session.adopt.preview",
  "session.history.read",
  "session.resume",
];
const OTHER = [
  "node.status",
  "integration.status.claude-code",
  "integration.plan.pi-rpc",
  "integration.apply.pi-rpc",
  "session.list",
  "connection.list",
];

void test("every operation that hashes a vendor binary gets 15 s", () => {
  HASHING.forEach((method) => {
    assert.equal(requestDeadlineMs(envelope(method)), 15_000, method);
  });
});

void test("every other operation, and a payload without a method, gets 5 s", () => {
  OTHER.forEach((method) => {
    assert.equal(requestDeadlineMs(envelope(method)), 5000, method);
  });
  assert.equal(
    requestDeadlineMs({ ...envelope("x"), payload: "not an object" }),
    5000,
  );
});

void test("the bridge always waits longer than the request it forwards", () => {
  [...HASHING, ...OTHER].forEach((method) => {
    assert.ok(
      bridgeDeadlineMs(envelope(method)) > requestDeadlineMs(envelope(method)),
      method,
    );
  });
  assert.equal(bridgeDeadlineMs(envelope("node.status")), 15_000);
});

void test("a usage refresh outlasts the Node's 45 s probe, and the bridge outlasts it", () => {
  const usage = envelope("connection.usage.show");
  assert.ok(requestDeadlineMs(usage) > 45_000);
  assert.equal(requestDeadlineMs(usage), USAGE_DEADLINE_MS);
  assert.equal(bridgeDeadlineMs(usage), 60_000);
});

void test("a CLI install or update outlasts the Node's 5 min npm run, and the bridge outlasts it", () => {
  ["harness.install.confirm", "harness.update.confirm"].forEach((method) => {
    const change = envelope(method);
    assert.ok(requestDeadlineMs(change) > 5 * 60_000, method);
    assert.equal(requestDeadlineMs(change), HARNESS_CHANGE_DEADLINE_MS);
    assert.ok(bridgeDeadlineMs(change) > requestDeadlineMs(change), method);
  });
});

void test("finishing a Claude Code sign-in outlasts the Node's 20 s bound, and the bridge outlasts it", () => {
  const complete = envelope("connection.login.complete");
  assert.ok(requestDeadlineMs(complete) > 20_000);
  assert.equal(requestDeadlineMs(complete), LOGIN_COMPLETE_DEADLINE_MS);
  assert.ok(bridgeDeadlineMs(complete) > requestDeadlineMs(complete));
});

void test("a Node snapshot, its restore preview and its confirmation get the snapshot deadline over the whole store", () => {
  [
    "node.snapshot.create",
    "node.snapshot.restore.confirm",
    "node.snapshot.restore.preview",
  ].forEach((method) => {
    const snapshot = envelope(method);
    assert.equal(requestDeadlineMs(snapshot), SNAPSHOT_DEADLINE_MS);
    assert.ok(bridgeDeadlineMs(snapshot) > requestDeadlineMs(snapshot));
  });
});

void test("terminal.wait outlasts the Node's 30 s wait bound, and the bridge outlasts it", () => {
  const wait = envelope("terminal.wait");
  assert.ok(requestDeadlineMs(wait) > 30_000);
  assert.equal(requestDeadlineMs(wait), TERMINAL_WAIT_DEADLINE_MS);
  assert.ok(bridgeDeadlineMs(wait) > requestDeadlineMs(wait));
});

void test("turn.interrupt outlasts the Node's stop window and teardown, and the bridge outlasts it", () => {
  const interrupt = envelope("turn.interrupt");
  assert.ok(
    requestDeadlineMs(interrupt) >=
      TURN_STOP_WINDOW_MS + TURN_STOP_TEARDOWN_MS + 5000,
  );
  assert.equal(requestDeadlineMs(interrupt), TURN_INTERRUPT_DEADLINE_MS);
  assert.ok(bridgeDeadlineMs(interrupt) > requestDeadlineMs(interrupt));
});
