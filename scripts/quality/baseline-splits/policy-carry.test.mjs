import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";

import {
  adapterEntries,
  adaptersOf,
  checkPolicyCarry,
  policyPath,
} from "./policy-carry.mjs";
import {
  abroad,
  commit,
  inRepository,
  lines,
  original,
  part,
  sibling,
} from "./testing/fixture.mjs";

const body = {
  adapter: "Event journal",
  allows: ["event-journal-reads/eventJournalTable"],
  reason: "The events module owns every read and write of the journal.",
};

/** @param {ReadonlyArray<string>} files @param {Record<string, unknown>} [changes] */
const adapter = (files, changes = {}) => ({ ...body, ...changes, files });

/** @param {ReadonlyArray<unknown>} adapters */
const policyText = (adapters) =>
  `export const effectBoundariesPolicy = { boundaryAdapters: ${JSON.stringify(adapters)} };\n`;

/** The original shrinks and a part appears in its package. */
const split = { [original]: lines(10), [part]: lines(10, "part") };

/**
 * The findings of a change to a policy that lists `before` at the base:
 * the tree holds `after` (a list of adapters, or the module's text) and
 * writes `files`, which `commit` records.
 * @param {Readonly<{ after: ReadonlyArray<unknown> | string; before: ReadonlyArray<unknown>; files?: Readonly<Record<string, string>> }>} change
 * @returns {Promise<ReadonlyArray<string>>}
 */
const findingsOf = ({ after, before, files = split }) => {
  /** @type {Promise<ReadonlyArray<string>>} */
  let pending = Promise.resolve([]);
  inRepository(
    (root, write) => {
      Object.entries(files).forEach(([path, text]) => {
        write(path, text);
      });
      write(policyPath, typeof after === "string" ? after : policyText(after));
      commit(root);
      // The check has read the repository when it returns its promise.
      pending = checkPolicyCarry(root, "base");
    },
    { [policyPath]: policyText(before) },
  );
  return pending;
};

/** The finding for a file whose entry the base lacks, without its advice. @param {string} file */
const lacking = (file) =>
  `${policyPath}: adapter "${body.adapter}" lists ${file}, an entry the base lacks`;

/** @param {Promise<ReadonlyArray<string>>} findings */
const heads = async (findings) => {
  const found = await findings;
  return found.map((finding) => finding.split("; ")[0]);
};

void test("an entry is its adapter's name, capabilities and reason, then the file", () => {
  assert.deepEqual(
    [
      ...adapterEntries([
        adapter(["a.ts", "b.ts"], { allows: ["x/two", "x/one", "x/two"] }),
      ]),
    ],
    [
      [`Event journal › x/one, x/two › ${body.reason} › a.ts`, 1],
      [`Event journal › x/one, x/two › ${body.reason} › b.ts`, 1],
    ],
  );
});

void test("the policy in the tree loads and lists one entry per adapter file", async () => {
  const adapters = await adaptersOf(
    readFileSync(join(repositoryRoot, policyPath), "utf8"),
  );
  assert.ok(adapters.length > 0);
  assert.equal(
    adapterEntries(adapters).size,
    adapters.flatMap(({ files }) => files).length,
  );
});

void test("a path moves to the file a split adds when its adapter is unchanged", async () => {
  assert.deepEqual(
    await findingsOf({
      after: [adapter([part, sibling])],
      before: [adapter([original, sibling])],
    }),
    [],
  );
});

void test("a policy the change leaves alone finds nothing", async () => {
  assert.deepEqual(
    await findingsOf({
      after: [adapter([original])],
      before: [adapter([original])],
      files: { [part]: lines(3) },
    }),
    [],
  );
});

void test("a path that leaves the policy, with no new one, only shrinks it", async () => {
  assert.deepEqual(
    await findingsOf({
      after: [adapter([sibling])],
      before: [adapter([original, sibling])],
    }),
    [],
  );
});

void test("a new rule fails, even when it lists only a file the split adds", async () => {
  assert.deepEqual(
    await heads(
      findingsOf({
        after: [adapter([original]), adapter([part], { adapter: "Another" })],
        before: [adapter([original])],
      }),
    ),
    [`${policyPath}: adapter "Another" lists ${part}, an entry the base lacks`],
  );
});

void test("a wider glob fails", async () => {
  assert.deepEqual(
    await heads(
      findingsOf({
        after: [adapter(["pkg/src/*.ts"])],
        before: [adapter([original])],
      }),
    ),
    [lacking("pkg/src/*.ts")],
  );
});

void test("a path the base lacks fails when no file of its adapter shrank", async () => {
  assert.deepEqual(
    await heads(
      findingsOf({
        after: [adapter([original, sibling])],
        before: [adapter([original])],
        files: {},
      }),
    ),
    [lacking(sibling)],
  );
});

void test("a split part fails when its original stays listed", async () => {
  assert.deepEqual(
    await heads(
      findingsOf({
        after: [adapter([original, part])],
        before: [adapter([original])],
      }),
    ),
    [lacking(part)],
  );
});

void test("a split part fails when its original did not shrink", async () => {
  assert.deepEqual(
    await heads(
      findingsOf({
        after: [adapter([part])],
        before: [adapter([original])],
        files: { [part]: lines(10, "part") },
      }),
    ),
    [lacking(part)],
  );
});

void test("a part in another package takes no path", async () => {
  assert.deepEqual(
    await heads(
      findingsOf({
        after: [adapter([abroad])],
        before: [adapter([original])],
        files: { [abroad]: lines(10, "part"), [original]: lines(10) },
      }),
    ),
    [lacking(abroad)],
  );
});

void test("a wider capability fails even when its path moves", async () => {
  assert.deepEqual(
    await heads(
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

void test("a changed reason fails even when its path moves", async () => {
  assert.deepEqual(
    await heads(
      findingsOf({
        after: [adapter([part], { reason: "Anything at all." })],
        before: [adapter([original])],
      }),
    ),
    [lacking(part)],
  );
});

void test("a path moved to another adapter's body fails", async () => {
  assert.deepEqual(
    await heads(
      findingsOf({
        after: [adapter([sibling]), adapter([part], { adapter: "Another" })],
        before: [adapter([sibling]), adapter([original])],
      }),
    ),
    [`${policyPath}: adapter "Another" lists ${part}, an entry the base lacks`],
  );
});

void test("a policy that cannot be read fails closed", async () => {
  const findings = await findingsOf({
    after: "export const effectBoundariesPolicy = {",
    before: [adapter([original])],
  });
  assert.equal(findings.length, 1);
  assert.match(findings[0] ?? "", /^.*: the tree's policy cannot be read \(/u);
});

void test("a planted widening fails the split that passed without it", async () => {
  const moved = adapter([part, sibling]);
  const before = [adapter([original, sibling])];
  assert.deepEqual(await findingsOf({ after: [moved], before }), []);
  const planted = adapter([part, sibling, "pkg/src/**/*.ts"]);
  assert.deepEqual(await heads(findingsOf({ after: [planted], before })), [
    lacking("pkg/src/**/*.ts"),
  ]);
  assert.deepEqual(await findingsOf({ after: [moved], before }), []);
});
