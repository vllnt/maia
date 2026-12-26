import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  baselinePath,
  checkRulesetBaseline,
} from "../../source-organization/index.mjs";
import { effectBoundariesRuleset } from "../plugin/index.mjs";
import { messagesOf, reportsOf } from "../testing/fixture.mjs";

import { harnessLiteral } from "./harness-literal.mjs";

const outside = "services/node/src/session/start.ts";
const ruleId = "maia-effect/harness-literal";
const text = `export const kind = "codex-cli";
export const other = \`claude-code\`;
export type Harness = "maia-agent" | "pi";
`;
const reported = [
  "harnessLiteral@1",
  "harnessLiteral@2",
  "harnessLiteral@3",
  "harnessLiteral@3",
];

void test("rejects an executor id outside the adapters and the registry, in a value or a type", () => {
  assert.deepEqual(reportsOf(harnessLiteral, outside, text), reported);
  assert.deepEqual(
    reportsOf(
      harnessLiteral,
      "packages/protocol/src/session/executor.ts",
      text,
    ),
    reported,
  );
});

void test("the message names the literal and the registry", () => {
  assert.deepEqual(
    messagesOf(harnessLiteral, outside, 'export const kind = "pi";\n'),
    [
      'Use the executor registry (services/node/src/harness/registry) instead of the literal "pi"; adapters keep their literals inside harness/<name>/ (docs/contributing/effect.mdx#harness-literals).',
    ],
  );
});

void test("admits an adapter folder and the registry", () => {
  [
    "claude/session.ts",
    "codex/transport/client.ts",
    "pi-managed/session-launch.ts",
    "pi-rpc/probe.ts",
    "registry/registry.ts",
  ].forEach((path) => {
    assert.deepEqual(
      reportsOf(harnessLiteral, `services/node/src/harness/${path}`, text),
      [],
      path,
    );
  });
});

void test("admits the protocol file that defines the ids and no other protocol file", () => {
  assert.deepEqual(
    reportsOf(harnessLiteral, "packages/protocol/src/executor/policy.ts", text),
    [],
  );
  [
    "packages/protocol/src/executor/index.ts",
    "packages/protocol/src/session/policy/policy.ts",
    "packages/protocol/src/policy.ts",
    "services/node/src/session/policy.ts",
  ].forEach((path) => {
    assert.deepEqual(reportsOf(harnessLiteral, path, text), reported, path);
  });
});

void test("rejects a harness folder that is not an adapter, and a lookalike", () => {
  [
    "services/node/src/harness/installed/catalog.ts",
    "services/node/src/harness/application/requests.ts",
    "services/node/src/harness/claude-sandbox/launch.ts",
    "services/node/src/harness/registry.ts",
    "services/node/src/session/harness/claude/session.ts",
    "apps/cli/src/harness/claude/session.ts",
  ].forEach((path) => {
    assert.deepEqual(reportsOf(harnessLiteral, path, text), reported, path);
  });
});

void test("covers neither tests nor test support", () => {
  [
    "services/node/src/session/start.test.ts",
    "services/node/src/session/testing/executors.ts",
    "services/node/src/harness/installed/testing/catalog.ts",
  ].forEach((path) => {
    assert.deepEqual(reportsOf(harnessLiteral, path, text), [], path);
  });
});

void test("accepts a string that only resembles an executor id", () => {
  const near = `export const names = ["claude", "claude-code-sandbox", "codex", "pi-rpc", "Pi", "maia-agents"];
export const label = \`pi-\${suffix}\`;
export const sentence = "Run claude-code here";
`;
  assert.deepEqual(reportsOf(harnessLiteral, outside, near), []);
});

/** Runs the ruleset's ledger check over a fixture tree whose ledger records one literal in `outside`. @param {string} source */
const checkFixture = (source) => {
  const root = mkdtempSync(join(tmpdir(), "maia-harness-literal-"));
  try {
    [
      [
        baselinePath,
        JSON.stringify({
          effectBoundaries: { [ruleId]: { [outside]: 1 } },
        }),
      ],
      [outside, source],
    ].forEach(([path = "", content = ""]) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    });
    return checkRulesetBaseline(effectBoundariesRuleset, {
      paths: [outside],
      root,
    }).findings;
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("a baselined file may keep its literal and may not grow", () => {
  assert.deepEqual(checkFixture('export const kind = "codex-cli";\n'), []);
  assert.deepEqual(
    checkFixture(
      'export const kind = "codex-cli";\nexport const next = "claude-code";\n',
    ),
    [
      `${outside}: ${ruleId} grew from 1 to 2 occurrences; fix the new ones, because the baseline only shrinks (docs/contributing/effect.mdx#baseline)`,
    ],
  );
  assert.deepEqual(checkFixture("export const kind = 1;\n"), [
    `scripts/quality/lint-policy/lint-policy-baseline.json: remove the resolved ${ruleId} entry for ${outside}`,
  ]);
});
