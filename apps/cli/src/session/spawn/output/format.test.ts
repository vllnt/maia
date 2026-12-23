import assert from "node:assert/strict";
import test from "node:test";

import { confirmed, type Spawned } from "./format.js";

const spawned: Spawned = {
  delivery: "new",
  executor: "codex",
  node: "worker",
  parentSessionId: `session_${"a".repeat(32)}`,
  receiptId: `receipt_${"b".repeat(32)}`,
  sessionId: `session_${"c".repeat(32)}`,
  state: "running",
};

void test("reports a spawned child with its parent, Node and receipt", () => {
  const text = confirmed.toText(confirmed.toResult(spawned));
  assert.match(text, new RegExp(`Session:\\s+${spawned.sessionId}\\n`, "u"));
  assert.match(
    text,
    new RegExp(`Parent:\\s+${spawned.parentSessionId}\\n`, "u"),
  );
  assert.match(text, /Node:\s+worker\n/u);
  assert.match(text, /Delivery:\s+new\n/u);
  assert.doesNotMatch(text, /Parent wake/u);
});

void test("says where to register a Node the parent's Node cannot read", () => {
  const local = confirmed.toText(
    confirmed.toResult({ ...spawned, unreachable: true }),
  );
  assert.match(
    local,
    /Parent wake:\s+none, Node local cannot read Node worker; register it there: maia node register <host> --name worker\n/u,
  );
  const remote = confirmed.toText(
    confirmed.toResult({ ...spawned, parentNode: "hub", unreachable: true }),
  );
  assert.match(
    remote,
    /Node hub cannot read Node worker; register it there: maia --node hub node register <host> --name worker\n/u,
  );
});
