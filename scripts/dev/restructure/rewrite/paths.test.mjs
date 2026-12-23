import assert from "node:assert/strict";
import test from "node:test";

import { planMove } from "../move.mjs";

import { extendAllowList, pathRewriter } from "./paths.mjs";

const files = [
  "services/node/src/pairing/store.ts",
  "services/node/src/pairing/store.test.ts",
  "services/node/src/pairing/pairing-store.ts",
  "services/node/src/pairing/index.ts",
  "services/node/package.json",
  "apps/web/src/host/frame.tsx",
  "scripts/lib/bundle.mjs",
];

/** @param {import("../plan.mjs").Plan} plan */
const moveOf = (plan) => {
  const { errors, move } = planMove(plan, files);
  assert.deepEqual(errors, []);
  return move;
};

const pairing = moveOf({
  moves: [
    {
      from: "services/node/src/pairing",
      to: "services/node/src/nodes/pairing",
    },
    {
      from: "services/node/src/pairing/pairing-store.ts",
      to: "services/node/src/nodes/pairing/records.ts",
    },
    { from: "apps/web/src/host", to: "apps/web/src/shell/host" },
    { from: "scripts/lib", to: "scripts/support" },
  ],
  testSubfolder: "test",
});
const rewrite = pathRewriter(pairing);

void test("a repository path is rewritten in any text file, the longest move first", () => {
  assert.equal(
    rewrite(
      ".github/workflows/ci.yml",
      "paths: [services/node/src/pairing/**, services/node/src/pairing/pairing-store.ts]\n",
    ),
    "paths: [services/node/src/nodes/pairing/**, services/node/src/nodes/pairing/records.ts]\n",
  );
  assert.equal(
    rewrite(
      "docs/contributing/development.mdx",
      "See `services/node/src/pairing/store.ts`.\n",
    ),
    "See `services/node/src/nodes/pairing/store.ts`.\n",
  );
  assert.equal(
    rewrite("turbo.json", '"$TURBO_ROOT$/services/node/src/pairing/store.ts"'),
    '"$TURBO_ROOT$/services/node/src/nodes/pairing/store.ts"',
  );
  assert.equal(
    rewrite(".github/workflows/ci.yml", "run: node ./scripts/lib/bundle.mjs"),
    "run: node ./scripts/support/bundle.mjs",
  );
});

void test("a moved test's path names its place in the test subfolder", () => {
  assert.equal(
    rewrite(
      "scripts/quality/dependency-graph.baseline.json",
      '["services/node/src/pairing/store.test.ts", "services/node/src/pairing/*.test.ts"]',
    ),
    '["services/node/src/nodes/pairing/test/store.test.ts", "services/node/src/nodes/pairing/test/*.test.ts"]',
  );
});

void test("a path matches whole segments only, and not before an escaped dot", () => {
  const text =
    "services/node/src/pairing-guard.ts and x/services/node/src/pairing and '''^services/node/src/pairing\\.test\\.ts$'''\n";
  assert.equal(rewrite(".github/workflows/ci.yml", text), text);
});

void test("documentation links follow a move: GitHub links and relative links", () => {
  assert.equal(
    rewrite(
      "docs/executors/acp.mdx",
      "[store](https://github.com/vllnt/maia/blob/main/services/node/src/pairing/store.ts) and [host](../../apps/web/src/host) and [frame](../../apps/web/src/host/frame.tsx#L3)\n",
    ),
    "[store](https://github.com/vllnt/maia/blob/main/services/node/src/nodes/pairing/store.ts) and [host](../../apps/web/src/shell/host) and [frame](../../apps/web/src/shell/host/frame.tsx#L3)\n",
  );
});

void test("a workspace-relative path is rewritten in that workspace's tooling, also from a subfolder", () => {
  assert.equal(
    rewrite(
      "services/node/package.json",
      '"vitest run src/pairing ./src/pairing/pairing-store.ts --import ../../scripts/lib/bundle.mjs"',
    ),
    '"vitest run src/nodes/pairing ./src/nodes/pairing/records.ts --import ../../scripts/support/bundle.mjs"',
  );
  assert.equal(
    rewrite(
      "services/node/scripts/tsconfig.json",
      '{ "include": ["../src/pairing/store.ts"] }',
    ),
    '{ "include": ["../src/nodes/pairing/store.ts"] }',
  );
  assert.equal(
    rewrite(
      "apps/web/scripts/front/one-ui.test.ts",
      'const SEAM = ["src/host/", "src/connection/"];',
    ),
    'const SEAM = ["src/shell/host/", "src/connection/"];',
  );
  const source = 'const path = "src/pairing/store.ts";\n';
  assert.equal(rewrite("services/node/src/session/run.ts", source), source);
  assert.equal(
    rewrite("apps/cli/package.json", '"src/pairing"'),
    '"src/pairing"',
  );
});

void test("a source move also moves the compiled paths an export map or script names", () => {
  assert.equal(
    rewrite(
      "services/node/package.json",
      '{ "exports": { "./pairing": { "types": "./dist/pairing/index.d.ts", "import": "./dist/pairing/pairing-store.js" } } }',
    ),
    '{ "exports": { "./pairing": { "types": "./dist/nodes/pairing/index.d.ts", "import": "./dist/nodes/pairing/records.js" } } }',
  );
  assert.equal(
    rewrite(
      "scripts/lib/bundle.mjs",
      '"services/node/dist/pairing/pairing-store.d.ts.map", "services/node/.test-dist/pairing"',
    ),
    '"services/node/dist/nodes/pairing/records.d.ts.map", "services/node/.test-dist/nodes/pairing"',
  );
  assert.equal(
    rewrite(
      "services/node/package.json",
      '"./dist/pairing-guard.js", "./dist/pairing/pairing-store-extra.js"',
    ),
    '"./dist/pairing-guard.js", "./dist/nodes/pairing/pairing-store-extra.js"',
    "a renamed file's stem matches that file only",
  );
});

void test("a chain of moves rewrites each path once", () => {
  const chain = pathRewriter(
    moveOf({
      moves: [
        {
          from: "services/node/src/pairing/store.ts",
          to: "services/node/src/pairing/index.ts",
        },
        {
          from: "services/node/src/pairing/index.ts",
          to: "services/node/src/pairing/main.ts",
        },
      ],
    }),
  );
  assert.equal(
    chain(
      "services/node/package.json",
      '"services/node/src/pairing/store.ts ./src/pairing/index.ts"',
    ),
    '"services/node/src/pairing/index.ts ./src/pairing/main.ts"',
  );
});

void test("a plan with no moves rewrites nothing", () => {
  assert.equal(
    pathRewriter(moveOf({ moves: [] }))(
      "services/node/package.json",
      "src/pairing",
    ),
    "src/pairing",
  );
});

void test("the secret scan's allow-list keeps every old path and adds each new one", () => {
  const text = [
    "paths = [",
    "  '''^services/node/src/pairing/store\\.test\\.ts$''',",
    "  '''^services/node/src/pairing/gone\\.test\\.ts$''',",
    "  '''^services/node/src/pairing/(store|index)\\.ts$'''",
    "]",
    "paths = ['''^services/node/src/pairing/pairing-store\\.ts$''']",
  ].join("\n");
  assert.deepEqual(extendAllowList(text, pairing), {
    notices: [
      ".gitleaks.toml: '''^services/node/src/pairing/(store|index)\\.ts$''' matches moved files; add their new paths beside it",
    ],
    text: [
      "paths = [",
      "  '''^services/node/src/pairing/store\\.test\\.ts$''',",
      "  '''^services/node/src/nodes/pairing/test/store\\.test\\.ts$''',",
      "  '''^services/node/src/pairing/gone\\.test\\.ts$''',",
      "  '''^services/node/src/pairing/(store|index)\\.ts$'''",
      "]",
      "paths = ['''^services/node/src/pairing/pairing-store\\.ts$''', '''^services/node/src/nodes/pairing/records\\.ts$''']",
    ].join("\n"),
  });
});
