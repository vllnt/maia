import assert from "node:assert/strict";
import test from "node:test";

import { pathRewriter } from "./paths.mjs";

const rewrite = pathRewriter([
  { from: "services/node/src/pairing", to: "services/node/src/nodes/pairing" },
  {
    from: "services/node/src/pairing/pairing-store.ts",
    to: "services/node/src/nodes/pairing/records.ts",
  },
]);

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
});

void test("a path matches whole segments only", () => {
  const text =
    "services/node/src/pairing-guard.ts and x/services/node/src/pairing\n";
  assert.equal(rewrite(".github/workflows/ci.yml", text), text);
});

void test("a workspace-relative path is rewritten in that workspace's configuration only", () => {
  assert.equal(
    rewrite(
      "services/node/package.json",
      '"vitest run src/pairing ./src/pairing/pairing-store.ts"',
    ),
    '"vitest run src/nodes/pairing ./src/nodes/pairing/records.ts"',
  );
  const source = 'const path = "src/pairing/store.ts";\n';
  assert.equal(rewrite("services/node/src/session/run.ts", source), source);
  assert.equal(
    rewrite("apps/cli/package.json", '"src/pairing"'),
    '"src/pairing"',
  );
});

void test("a plan with no moves rewrites nothing", () => {
  assert.equal(
    pathRewriter([])("services/node/package.json", "src/pairing"),
    "src/pairing",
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
