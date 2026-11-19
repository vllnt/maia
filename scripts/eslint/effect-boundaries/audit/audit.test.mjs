import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { auditAllowList, checkEffectBoundaries } from "./audit.mjs";

const adapter = "Fixture adapter";
const file = "packages/example/src/bridge/bridge.ts";

/**
 * Audits allowances against a fixture tree with one async adapter file and
 * its test.
 * @param {ReadonlyArray<Readonly<{ allows: ReadonlyArray<string>; files: ReadonlyArray<string> }>>} entries
 */
const auditFixture = (entries) => {
  const root = mkdtempSync(join(tmpdir(), "maia-effect-audit-"));
  try {
    [
      [file, "export const load = async () => 1;\n"],
      ["packages/example/src/bridge/bridge.test.ts", "export {};\n"],
    ].forEach(([path = "", text = ""]) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    });
    return auditAllowList(
      root,
      entries.map((entry) => ({ ...entry, adapter, reason: "fixture" })),
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("a used, known allowance on an application file passes", () => {
  assert.deepEqual(
    auditFixture([
      { allows: ["promise-orchestration/asyncFunction"], files: [file] },
    ]),
    [],
  );
});

void test("an unknown capability fails", () => {
  const [finding, ...rest] = auditFixture([
    { allows: ["promise-orchestration/later"], files: [file] },
  ]);
  assert.equal(rest.length, 0);
  assert.match(finding ?? "", /allows unknown promise-orchestration\/later/u);
});

void test("an unused allowance fails and says the list only shrinks", () => {
  assert.deepEqual(
    auditFixture([{ allows: ["promise-orchestration/await"], files: [file] }]),
    [
      `scripts/eslint/effect-boundaries/policy/policy.mjs: ${file} no longer uses promise-orchestration/await; remove that ${adapter} allowance, because the allow-list only shrinks (docs/contributing/effect.mdx#boundary-adapters)`,
    ],
  );
});

void test("a missing file or a test file fails", () => {
  const findings = auditFixture([
    {
      allows: ["promise-orchestration/asyncFunction"],
      files: [
        "packages/example/src/bridge/missing.ts",
        "packages/example/src/bridge/bridge.test.ts",
      ],
    },
  ]);
  assert.equal(findings.length, 2);
  assert.match(findings[0] ?? "", /missing\.ts, which does not exist/u);
  assert.match(
    findings[1] ?? "",
    /bridge\.test\.ts, which is not application source/u,
  );
});

void test("the repository matches its Effect ledger and uses every allowance", () => {
  const { findings, summary } = checkEffectBoundaries();
  assert.deepEqual(findings, []);
  assert.match(summary[0] ?? "", /^Effect-boundary baseline: \d+ entries/u);
});
