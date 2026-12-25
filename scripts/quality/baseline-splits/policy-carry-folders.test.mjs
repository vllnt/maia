import assert from "node:assert/strict";
import test from "node:test";

import { lines, original, part, sibling } from "./testing/fixture.mjs";
import {
  adapter,
  findingsOf,
  heads,
  lacking,
  removing,
} from "./testing/policy-fixture.mjs";

const elsewhere = "pkg/lib/original-part.ts";
const below = "pkg/src/nested/original-part.ts";
const inner = "pkg/src/deep/inner.ts";
const shallow = "pkg/src/z.ts";
const deep = "pkg/src/deep/a.ts";

/** @param {string} file */
const reads = (file) => `Reads ${file} at start.`;

void test("a path moves to a file below the folder of the file that shrank", async () => {
  assert.deepEqual(
    await findingsOf({
      after: [adapter([below])],
      before: [adapter([original])],
      files: { [below]: lines(10, "part"), [original]: lines(10) },
    }),
    [],
  );
});

void test("a path never moves to an unrelated folder of its package", async () => {
  assert.deepEqual(
    await heads(
      findingsOf({
        after: [adapter([elsewhere])],
        before: [adapter([original])],
        files: { [elsewhere]: lines(10, "part"), [original]: lines(10) },
      }),
    ),
    [lacking(elsewhere)],
  );
});

void test("the deepest folder hands on first, so a shallow file still finds room", async () => {
  assert.deepEqual(
    await findingsOf({
      after: [adapter([shallow, deep])],
      before: [adapter([original, inner])],
      files: {
        [deep]: lines(10, "deep"),
        [inner]: lines(10, "inner"),
        [original]: lines(10),
        [shallow]: lines(10, "shallow"),
      },
      more: { [inner]: lines(20, "inner") },
    }),
    [],
  );
});

void test("a reason that names a path cannot be rewritten to move it", async () => {
  assert.deepEqual(
    await heads(
      findingsOf({
        after: [adapter([sibling], { reason: reads(part) })],
        before: [adapter([sibling], { reason: reads(original) })],
      }),
    ),
    [lacking(sibling)],
  );
});

void test("a split still moves a path that its reason names too", async () => {
  assert.deepEqual(
    await findingsOf({
      after: [adapter([part], { reason: reads(original) })],
      before: [adapter([original], { reason: reads(original) })],
    }),
    [],
  );
});

void test("a renamed file carries nothing, and the finding says so", async () => {
  const [finding = ""] = await findingsOf({
    after: [adapter([part])],
    before: [adapter([original])],
    change: removing(original),
    files: { [part]: lines(16) },
  });
  assert.ok(finding.startsWith(lacking(part)));
  assert.match(finding, /a renamed or deleted file carries nothing/u);
});

void test("a deleted file carries nothing", async () => {
  assert.deepEqual(
    await heads(
      findingsOf({
        after: [adapter([part])],
        before: [adapter([original])],
        change: removing(original),
        files: { [part]: lines(10, "part") },
      }),
    ),
    [lacking(part)],
  );
});
