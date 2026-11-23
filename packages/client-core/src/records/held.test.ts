import assert from "node:assert/strict";
import test from "node:test";

import {
  admits,
  applyRead,
  type Held,
  holdsRevision,
  listed,
  removeRead,
  settle,
  type Snapshot,
} from "./held.js";

const row = (id: string, revision: string, seq: number): Held<string> => ({
  id,
  record: `${id}@${revision}#${String(seq)}`,
  revision,
  seq,
});

const snapshotOf = (
  rows: readonly Held<string>[],
  seq = 1,
  instanceId = "instance_one",
): Snapshot<string> => ({
  instanceId,
  rows: new Map(rows.map((held) => [held.id, held])),
  seq,
  truncated: false,
});

const reloaded = (snapshot: Snapshot<string>): Snapshot<string> => ({
  ...snapshot,
  reload: "resync",
});

const records = (snapshot: Snapshot<string>) =>
  [...snapshot.rows.values()].map((held) => held.record);

void test("a read replaces a held record only with a newer revision, compared as numbers", () => {
  const held = row("a", "9", 1);
  assert.equal(admits(held, row("a", "8", 2)), false);
  assert.equal(admits(held, row("a", "10", 2)), true);
  assert.equal(admits(undefined, row("a", "1", 1)), true);
});

void test("a read of the same revision replaces the copy only when the view issued it later", () => {
  const held = row("a", "3", 4);
  assert.equal(admits(held, row("a", "3", 3)), false);
  assert.equal(admits(held, row("a", "3", 4)), false);
  assert.equal(admits(held, row("a", "3", 5)), true);
});

void test("a snapshot knows which revisions it already holds", () => {
  const snapshot = snapshotOf([row("a", "5", 1)]);
  assert.equal(holdsRevision(snapshot, "a", "5"), true);
  assert.equal(holdsRevision(snapshot, "a", "4"), true);
  assert.equal(holdsRevision(snapshot, "a", "6"), false);
  assert.equal(holdsRevision(snapshot, "b", "1"), false);
});

void test("applying an older read returns the same snapshot", () => {
  const snapshot = snapshotOf([row("a", "5", 1)]);
  assert.equal(applyRead(snapshot, row("a", "4", 2)), snapshot);
  assert.deepEqual(records(applyRead(snapshot, row("a", "6", 3))), ["a@6#3"]);
});

void test("an applied read keeps the reload marker and the instance", () => {
  const snapshot = reloaded(snapshotOf([row("a", "1", 1)]));
  const next = applyRead(snapshot, row("b", "1", 2));
  assert.equal(next.reload, "resync");
  assert.equal(next.instanceId, "instance_one");
  assert.deepEqual(records(next), ["a@1#1", "b@1#2"]);
});

void test("a record past the cap marks the snapshot truncated and is not held", () => {
  const snapshot = snapshotOf([row("a", "1", 1), row("b", "1", 1)]);
  const capped = applyRead(snapshot, row("c", "1", 2), { cap: 2 });
  assert.equal(capped.truncated, true);
  assert.deepEqual(records(capped), ["a@1#1", "b@1#1"]);
  const updated = applyRead(capped, row("a", "2", 3), { cap: 2 });
  assert.deepEqual(records(updated), ["a@2#3", "b@1#1"]);
});

void test("a carried detail survives a replacing read", () => {
  const snapshot = snapshotOf([row("a", "1", 1)]);
  const next = applyRead(snapshot, row("a", "2", 2), {
    carry: (held, read) => `${read}+${held}`,
  });
  assert.deepEqual(records(next), ["a@2#2+a@1#1"]);
});

void test("a missing record leaves unless a later read saw it", () => {
  const snapshot = snapshotOf([row("a", "1", 5)]);
  assert.deepEqual(records(removeRead(snapshot, "a", 6)), []);
  assert.equal(removeRead(snapshot, "a", 5), snapshot);
  assert.equal(removeRead(snapshot, "a", 4), snapshot);
  assert.equal(removeRead(snapshot, "b", 9), snapshot);
});

void test("a record that leaves keeps the reload marker", () => {
  const snapshot = reloaded(snapshotOf([row("a", "1", 5), row("b", "1", 5)]));
  const next = removeRead(snapshot, "a", 6);
  assert.deepEqual(records(next), ["b@1#5"]);
  assert.equal(next.reload, "resync");
});

void test("a list read holds the cap and says it cut the list", () => {
  const held = ["a", "b", "c"].map((id) => row(id, "1", 1));
  const input = { held, instanceId: "instance_one", more: false, seq: 1 };
  assert.deepEqual(records(listed(input, 3)), ["a@1#1", "b@1#1", "c@1#1"]);
  assert.equal(listed(input, 3).truncated, false);
  assert.deepEqual(records(listed(input, 2)), ["a@1#1", "b@1#1"]);
  assert.equal(listed(input, 2).truncated, true);
  assert.equal(listed({ ...input, more: true }, 3).truncated, true);
});

void test("a list read that names a record twice keeps the newer revision", () => {
  const held = [row("a", "2", 1), row("a", "3", 1), row("a", "1", 1)];
  const snapshot = listed({
    held,
    instanceId: "instance_one",
    more: false,
    seq: 1,
  });
  assert.deepEqual(records(snapshot), ["a@3#1"]);
});

void test("a fresh list never rolls a row back to an older revision", () => {
  const current = snapshotOf([row("a", "5", 3), row("b", "2", 3)], 3);
  const fresh = snapshotOf([row("a", "4", 2), row("b", "3", 2)], 2);
  assert.deepEqual(records(settle(current, fresh)), ["a@5#3", "b@3#2"]);
});

void test("a fresh list keeps a record that a read after it saw and drops one it predates", () => {
  const current = snapshotOf(
    [row("seen-later", "1", 5), row("gone", "1", 1)],
    1,
  );
  const fresh = snapshotOf([row("kept", "1", 2)], 2);
  assert.deepEqual(records(settle(current, fresh)), [
    "kept@1#2",
    "seen-later@1#5",
  ]);
});

void test("a fresh list from another Node instance replaces the snapshot and says so", () => {
  const current = snapshotOf([row("a", "9", 3)], 3, "instance_one");
  const fresh = snapshotOf([row("a", "1", 1)], 1, "instance_two");
  const settled = settle(current, fresh);
  assert.deepEqual(records(settled), ["a@1#1"]);
  assert.equal(settled.reload, "instance-changed");
  assert.equal(settled.instanceId, "instance_two");
});

void test("a fresh list keeps its reload reason and the first list stands alone", () => {
  const current = snapshotOf([row("a", "1", 1)], 1);
  const fresh = reloaded(snapshotOf([row("a", "1", 2)], 2));
  assert.equal(settle(current, fresh).reload, "resync");
  assert.equal(settle(undefined, fresh), fresh);
});
