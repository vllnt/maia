import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { ESLint } from "eslint";

import {
  baselinePath,
  checkRulesetBaseline,
} from "../../source-organization/index.mjs";
import {
  effectBoundariesRuleset,
  makeEffectBoundaries,
} from "../plugin/index.mjs";
import { effectBoundariesPolicy } from "../policy/index.mjs";
import { messagesOf, reportsOf } from "../testing/fixture.mjs";

import { writeMask } from "./write-mask.mjs";

const ruleId = "maia-effect/write-mask";
const nodeFile = "services/node/src/orders/reader.ts";
const oldFile = "services/node/src/orders/old.ts";
const owner =
  "services/node/src/runtime/process/resource/launch/private-group.ts";
/** Plain JavaScript: the ESLint fixture has no TypeScript parser. */
const inlineMask = `export const shared = (info) => (info.mode & 0o022) !== 0;
`;
const clean = `export const shared = (info) => info.uid !== 0;
`;

/** @param {string} text */
const masks = (text) => reportsOf(writeMask, nodeFile, text);

void test("reports an octal group or other write mask on either side of &", () => {
  assert.deepEqual(
    masks(`const a = (info.mode & 0o022) === 0;
const b = (0o020 & stat.mode) !== 0;
const c = (mode & 0o002) !== 0;
const d = (Number(metadata.mode) & 0o022) === 0;
const e = (((yield* files.stat(path)).mode & 0o002)) !== 0;
`),
    [
      "inlineMask@1",
      "inlineMask@2",
      "inlineMask@3",
      "inlineMask@4",
      "inlineMask@5",
    ],
  );
});

void test("reports a const mask at its literal, once, wherever & uses it", () => {
  assert.deepEqual(
    masks(`const POSIX_WRITABLE_BY_OTHERS = 0o022;
export const safe = (metadata) =>
  (Number(metadata.mode) & POSIX_WRITABLE_BY_OTHERS) === 0 &&
  (metadata.mode & POSIX_WRITABLE_BY_OTHERS) === 0;
`),
    ["inlineMask@1"],
  );
  assert.deepEqual(
    masks(`const GROUP_OTHER_WRITE = 18;
export const shared = (info) => (info.mode & GROUP_OTHER_WRITE) !== 0;
`),
    ["inlineMask@1"],
  );
});

void test("reports a decimal or hex mask only against a .mode read", () => {
  assert.deepEqual(
    masks(`const a = (info.mode & 18) !== 0;
const b = (0x10 & Number(stat.mode)) !== 0;
const c = ((info.mode) & 2) !== 0;
`),
    ["inlineMask@1", "inlineMask@2", "inlineMask@3"],
  );
  assert.deepEqual(
    masks(`const parity = (value & 2) !== 0;
const flags = (header.flags & 16) !== 0;
const index = list.length & 18;
const size = 2;
const pair = (value & size) !== 0;
const max = 16;
export const capped = Math.min(count, max) === 2;
`),
    [],
  );
});

void test("does not report private-file, execute or sticky-bit masks", () => {
  assert.deepEqual(
    masks(`const a = (stat.mode & 0o077) !== 0;
const b = (stat.mode & 0o777) === 0o600;
const c = (stat.mode & 0o111) !== 0;
const d = (stat.mode & 0o1000) !== 0;
const e = (stat.mode & 0o700) === 0o700;
const f = stat.mode | 0o022;
const g = process.umask(0o022);
`),
    [],
  );
});

void test("covers Node testing helpers, not tests or other workspaces", () => {
  assert.deepEqual(
    reportsOf(
      writeMask,
      "services/node/src/orders/testing/files.ts",
      inlineMask,
    ),
    ["inlineMask@1"],
  );
  assert.deepEqual(
    reportsOf(writeMask, "services/node/src/orders/reader.test.ts", inlineMask),
    [],
  );
  assert.deepEqual(
    reportsOf(writeMask, "packages/example/src/orders/reader.ts", inlineMask),
    [],
  );
});

void test("private-group.ts alone may hold the masks", () => {
  const allowed = effectBoundariesPolicy.boundaryAdapters.filter(({ allows }) =>
    allows.some((capability) => capability.startsWith("write-mask/")),
  );
  assert.deepEqual(
    allowed.map(({ allows, files }) => ({ allows, files })),
    [{ allows: ["write-mask/inlineMask"], files: [owner] }],
  );
  assert.deepEqual(reportsOf(writeMask, owner, inlineMask), []);
});

/**
 * A repository fixture: the files, and the ledger of the rule.
 * @param {Readonly<Record<string, string>>} files
 * @param {Readonly<Record<string, Readonly<Record<string, number>>>>} ledger
 * @param {(root: string) => Promise<void> | void} callback
 */
const withRepository = async (files, ledger, callback) => {
  const root = mkdtempSync(join(tmpdir(), "maia-write-mask-"));
  try {
    Object.entries(files).forEach(([path, text]) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    });
    mkdirSync(join(root, "scripts/quality/lint-policy"), { recursive: true });
    writeFileSync(
      join(root, baselinePath),
      JSON.stringify({ effectBoundaries: ledger }),
    );
    await callback(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} root @param {ReadonlyArray<string>} paths */
const ratchet = (root, paths) =>
  checkRulesetBaseline(effectBoundariesRuleset, { paths, root }).findings;

void test("a new inline mask fails the ratchet, and a resolved entry must go", () =>
  withRepository(
    { [nodeFile]: inlineMask, [oldFile]: clean },
    { [ruleId]: { [oldFile]: 1 } },
    (root) => {
      assert.deepEqual(ratchet(root, [nodeFile, oldFile]), [
        `${nodeFile}: new ${ruleId} violation; run ESLint on it and fix it, because the baseline only shrinks (docs/contributing/effect.mdx#baseline)`,
        `${baselinePath}: remove the resolved ${ruleId} entry for ${oldFile}`,
      ]);
    },
  ));

void test("ESLint reports a new inline mask with the fix named", () =>
  withRepository({}, {}, async (root) => {
    const eslint = new ESLint({
      cwd: root,
      overrideConfig: [
        makeEffectBoundaries({ baselineFile: join(root, baselinePath), root }),
      ],
      overrideConfigFile: true,
    });
    const [result] = await eslint.lintText(inlineMask, {
      filePath: join(root, nodeFile),
    });
    const messages = (result?.messages ?? []).map(
      ({ message, ruleId: id }) => ({ id, message }),
    );
    assert.deepEqual(messages, [
      { id: ruleId, message: messagesOf(writeMask, nodeFile, inlineMask)[0] },
    ]);
    assert.equal(
      messages[0]?.message,
      "Call ownershipProblem() from runtime/process/resource/launch/private-group.ts to decide who may write a path; an inline group/other write mask drifts from it (umask 002 private groups) (docs/contributing/effect.mdx#write-masks).",
    );
  }));

void test("reports a bigint write mask, as Node's bigint stats read modes", () => {
  assert.deepEqual(
    masks(`const a = (metadata.mode & 0o022n) === 0n;
const b = (metadata.mode & 18n) !== 0n;
const c = (BigInt(metadata.mode) & 0x12n) !== 0n;
const MASK = 0o002n;
const d = (metadata.mode & MASK) === 0n;
const e = (metadata.mode & 0o077n) === 0n;
`),
    ["inlineMask@1", "inlineMask@2", "inlineMask@3", "inlineMask@4"],
  );
});

void test("resolves a const mask through the nearest scope that declares it", () => {
  assert.deepEqual(
    masks(`export const setUmask = () => {
  const mask = 0o022;
  return process.umask(mask);
};
export const isPrivate = (stat: { mode: number }) => {
  const mask = 0o077;
  return (stat.mode & mask) === 0;
};
const MASK = 0o022;
export const hasBits = (stat: { mode: number }, MASK: number) =>
  (stat.mode & MASK) !== 0;
const checkA = (info: { mode: number }) => {
  const shared = 0o022;
  return (info.mode & shared) !== 0;
};
const checkB = (info: { mode: number }) => {
  const shared = 0o002;
  return (info.mode & shared) !== 0;
};
const unrelated = () => {
  const shared = 2;
  return shared;
};
`),
    ["inlineMask@13", "inlineMask@17"],
  );
});

void test("sees through as, satisfies, <T>, ! and &=", () => {
  assert.deepEqual(
    masks(`const AS_CONST = 0o022 as const;
const a = (info.mode & AS_CONST) !== 0;
const b = (info.mode & (0o020 satisfies number)) !== 0;
const c = (info.mode! & 18) !== 0;
const d = ((info.mode as number) & 0x12) !== 0;
const e = (Number(info.mode!) & 18) !== 0;
const f = (info["mode"] & 2) !== 0;
let bits = info.mode;
bits &= 0o002;
`),
    [
      "inlineMask@1",
      "inlineMask@3",
      "inlineMask@4",
      "inlineMask@5",
      "inlineMask@6",
      "inlineMask@7",
      "inlineMask@9",
    ],
  );
});
