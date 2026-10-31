import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";

import {
  bundleSizes,
  clientBundleSizes,
  filesBelow,
  installSize,
  lockfilePackages,
  parsePackOutput,
  protocolDeclarationSizes,
  standaloneSizes,
} from "./size.mjs";

/** @param {import("node:test").TestContext} context */
const createRoot = (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-size-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  return root;
};

/** @param {string} root @param {string} path @param {string | Buffer} content */
const put = (root, path, content) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};

void test("measures built standalone bundles, or says how to build them", (context) => {
  const root = createRoot(context);
  put(root, "apps/cli/dist/bin/maia.mjs", "x".repeat(1234));
  assert.deepEqual(standaloneSizes(root), [
    { metric: "cli.standalone.bytes", value: 1234 },
    {
      metric: "node.standalone.bytes",
      reason:
        "services/node/dist/bin/maia-node.mjs is missing; run pnpm build, or pass --build",
      status: "unavailable",
    },
  ]);
});

void test("sums the Node's launcher and bundle", (context) => {
  const root = createRoot(context);
  put(root, "services/node/dist/bin/maia-node.mjs", "x".repeat(10));
  put(root, "services/node/dist/bin/maia-node-main.mjs", "y".repeat(500));
  assert.deepEqual(standaloneSizes(root)[1], {
    metric: "node.standalone.bytes",
    value: 510,
  });
});

void test("reads npm pack's size inventory", () => {
  assert.deepEqual(
    parsePackOutput(
      '[{ "entryCount": 3, "files": [], "size": 10, "unpackedSize": 30 }]',
    ),
    { entryCount: 3, size: 10, unpackedSize: 30 },
  );
  assert.throws(() => parsePackOutput("[{}]"), /no size inventory/u);
});

void test("sums client bundles raw, gzipped and for the entry", (context) => {
  const entry = Buffer.from("a".repeat(5000));
  const chunk = Buffer.from("console.log(1);\n".repeat(50));
  assert.deepEqual(
    bundleSizes([
      { content: entry, path: "/x/_expo/static/js/web/entry-abc.js" },
      { content: chunk, path: "/x/_expo/static/js/web/index-def.js" },
    ]),
    [
      {
        metric: "client.web.js.bytes",
        value: entry.byteLength + chunk.byteLength,
      },
      {
        metric: "client.web.js.gzip_bytes",
        value:
          gzipSync(entry, { level: 9 }).byteLength +
          gzipSync(chunk, { level: 9 }).byteLength,
      },
      { metric: "client.web.entry.bytes", value: entry.byteLength },
      { metric: "client.web.js.files", value: 2 },
    ],
  );
  const root = createRoot(context);
  assert.equal(clientBundleSizes(root).length, 4);
  assert.ok(
    clientBundleSizes(root).every((measurement) => "status" in measurement),
  );
});

void test("counts installed files once, without following pnpm's links", (context) => {
  const root = createRoot(context);
  put(root, "node_modules/.pnpm/a@1/node_modules/a/index.js", "1234");
  put(root, "node_modules/.pnpm/b@1/node_modules/b/index.js", "123456");
  symlinkSync(
    join(root, "node_modules/.pnpm/a@1/node_modules/a"),
    join(root, "node_modules/.pnpm/b@1/node_modules/a"),
  );
  assert.equal(filesBelow(join(root, "node_modules/.pnpm")).length, 2);
  assert.deepEqual(installSize(root), {
    metric: "repository.install.bytes",
    value: 10,
  });
});

void test("counts lockfile packages", (context) => {
  const root = createRoot(context);
  put(
    root,
    "pnpm-lock.yaml",
    "lockfileVersion: '9.0'\npackages:\n  a@1.0.0:\n    resolution: {}\n  b@2.0.0:\n    resolution: {}\n",
  );
  assert.deepEqual(lockfilePackages(root), {
    metric: "repository.lockfile.packages",
    value: 2,
  });
});

void test("measures each protocol export's declaration graph", (context) => {
  const root = createRoot(context);
  put(
    root,
    "packages/protocol/package.json",
    JSON.stringify({
      exports: {
        ["."]: { types: "./dist/index.d.ts" },
        ["./missing"]: { types: "./dist/missing.d.ts" },
      },
    }),
  );
  put(root, "packages/protocol/dist/index.d.ts", 'export * from "./a.js";\n');
  put(root, "packages/protocol/dist/a.d.ts", "export type A = 1;\n");
  const [files, bytes, ...missing] = protocolDeclarationSizes(root);
  assert.deepEqual(files, {
    metric: "protocol.declarations.files",
    subject: ".",
    value: 2,
  });
  const graphBytes =
    'export * from "./a.js";\n'.length + "export type A = 1;\n".length;
  assert.deepEqual(bytes, {
    metric: "protocol.declarations.bytes",
    subject: ".",
    value: graphBytes,
  });
  assert.equal(missing.length, 2);
  assert.ok(missing.every((measurement) => "status" in measurement));
});
