import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";
import { effectBoundariesPolicy } from "../../eslint/effect-boundaries/policy/policy.mjs";

import { adapterEntries, policyPath, readPolicy } from "./policy-carry.mjs";
import { abroad, lines, original, part, sibling } from "./testing/fixture.mjs";
import {
  adapter,
  body,
  findingsOf,
  heads,
  lacking,
} from "./testing/policy-fixture.mjs";

/** @param {Record<string, unknown>} changes */
const entriesOf = (changes) => [
  ...adapterEntries([adapter(["a.ts"], changes)]).keys(),
];

void test("an entry is its adapter's body, then the file", () => {
  const entries = entriesOf({ allows: ["x/two", "x/one", "x/two"] });
  assert.equal(entries.length, 1);
  assert.ok(entries[0]?.endsWith("\0 › a.ts"));
  assert.deepEqual(entriesOf({ allows: ["x/one", "x/two"] }), entries);
  [{ adapter: "Another" }, { allows: ["x/one"] }, { reason: "Else." }].forEach(
    (changes) => {
      assert.notDeepEqual(
        entriesOf({ allows: ["x/one", "x/two"], ...changes }),
        entries,
      );
    },
  );
});

void test("the policy in the tree reads as the module lists it, one entry per adapter file", () => {
  const read = readPolicy(
    readFileSync(join(repositoryRoot, policyPath), "utf8"),
  );
  const adapters = effectBoundariesPolicy.boundaryAdapters;
  assert.ok(adapters.length > 0);
  assert.deepEqual(read?.adapters, adapters);
  assert.equal(
    adapterEntries(adapters).size,
    adapters.flatMap(({ files }) => files).length,
  );
});

void test("a path moves to the file a split adds when its adapter is unchanged", () => {
  assert.deepEqual(
    findingsOf({
      after: [adapter([part, sibling])],
      before: [adapter([original, sibling])],
    }),
    [],
  );
});

void test("a policy the change leaves alone finds nothing", () => {
  assert.deepEqual(
    findingsOf({
      after: [adapter([original])],
      before: [adapter([original])],
      files: { [part]: lines(3) },
    }),
    [],
  );
});

void test("a path that leaves the policy, with no new one, only shrinks it", () => {
  assert.deepEqual(
    findingsOf({
      after: [adapter([sibling])],
      before: [adapter([original, sibling])],
    }),
    [],
  );
});

void test("a new adapter fails, even when it takes the path a split frees", () => {
  assert.deepEqual(
    heads(
      findingsOf({
        after: [adapter([part], { adapter: "Another" })],
        before: [adapter([original])],
      }),
    ),
    [`${policyPath}: adapter "Another" lists ${part}, an entry the base lacks`],
  );
});

void test("a wider glob fails", () => {
  assert.deepEqual(
    heads(
      findingsOf({
        after: [adapter(["pkg/src/*.ts"])],
        before: [adapter([original])],
      }),
    ),
    [lacking("pkg/src/*.ts")],
  );
});

void test("a path the base lacks fails when no file of its adapter shrank", () => {
  assert.deepEqual(
    heads(
      findingsOf({
        after: [adapter([original, sibling])],
        before: [adapter([original])],
        files: {},
      }),
    ),
    [lacking(sibling)],
  );
});

void test("a split part fails when its original stays listed", () => {
  assert.deepEqual(
    heads(
      findingsOf({
        after: [adapter([original, part])],
        before: [adapter([original])],
      }),
    ),
    [lacking(part)],
  );
});

void test("a split part fails when its original did not shrink", () => {
  assert.deepEqual(
    heads(
      findingsOf({
        after: [adapter([part])],
        before: [adapter([original])],
        files: { [part]: lines(10, "part") },
      }),
    ),
    [lacking(part)],
  );
});

void test("a part in another package takes no path", () => {
  assert.deepEqual(
    heads(
      findingsOf({
        after: [adapter([abroad])],
        before: [adapter([original])],
        files: { [abroad]: lines(10, "part"), [original]: lines(10) },
      }),
    ),
    [lacking(abroad)],
  );
});

void test("a part in a package the change creates takes no path", () => {
  const inner = "pkg/src/inner/original-part.ts";
  assert.deepEqual(
    heads(
      findingsOf({
        after: [adapter([inner])],
        before: [adapter([original])],
        files: {
          [inner]: lines(10, "part"),
          [original]: lines(10),
          "pkg/src/inner/package.json": '{"name":"inner"}',
        },
      }),
    ),
    [lacking(inner)],
  );
});

void test("a wider capability fails even when its path moves", () => {
  assert.deepEqual(
    heads(
      findingsOf({
        after: [
          adapter([part], {
            allows: [...body.allows, "restricted-imports/fs"],
          }),
        ],
        before: [adapter([original])],
      }),
    ),
    [lacking(part)],
  );
});

void test("a changed reason fails even when its path moves", () => {
  assert.deepEqual(
    heads(
      findingsOf({
        after: [adapter([part], { reason: "Anything at all." })],
        before: [adapter([original])],
      }),
    ),
    [lacking(part)],
  );
});

void test("a path moved to another adapter's body fails", () => {
  assert.deepEqual(
    heads(
      findingsOf({
        after: [adapter([sibling]), adapter([part], { adapter: "Another" })],
        before: [adapter([sibling]), adapter([original])],
      }),
    ),
    [`${policyPath}: adapter "Another" lists ${part}, an entry the base lacks`],
  );
});

void test("an entry that moves to a file the split did not add fails", () => {
  assert.deepEqual(
    heads(
      findingsOf({
        after: [adapter([sibling])],
        before: [adapter([original])],
      }),
    ),
    [lacking(sibling)],
  );
});

void test("a planted widening fails the split that passed without it", () => {
  const moved = adapter([part, sibling]);
  const before = [adapter([original, sibling])];
  assert.deepEqual(findingsOf({ after: [moved], before }), []);
  const planted = adapter([part, sibling, "pkg/src/**/*.ts"]);
  assert.deepEqual(heads(findingsOf({ after: [planted], before })), [
    lacking("pkg/src/**/*.ts"),
  ]);
  assert.deepEqual(findingsOf({ after: [moved], before }), []);
});
