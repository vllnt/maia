import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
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

import { formatPayloadSizes } from "../../../lib/release/standalone-payload.mjs";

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

const cliText = "x".repeat(1234);

/** @param {string} root @param {Readonly<Record<string, unknown>>} [override] */
const putCli = (root, override = {}) => {
  put(root, "apps/cli/dist/bin/maia.mjs", cliText);
  put(
    root,
    "apps/cli/dist/bin/maia.payload.meta.json",
    formatPayloadSizes({
      fileBytes: 1234,
      loaderBytes: 34,
      payloadBytes: 900,
      sha256: createHash("sha256").update(cliText).digest("hex"),
      ...override,
    }),
  );
};

void test("counts the CLI's loader and brotli payload, not its base64 text", (context) => {
  const root = createRoot(context);
  putCli(root);
  assert.deepEqual(standaloneSizes(root)[0], {
    metric: "cli.standalone.bytes",
    value: 934,
  });
});

/** @param {string} root */
const unavailableBecause = (root) => {
  const [cli] = standaloneSizes(root);
  return cli?.metric === "cli.standalone.bytes" && "reason" in cli
    ? cli.reason
    : "";
};

void test("fails closed when the CLI's payload sizes are missing or invalid", (context) => {
  const sidecar = "apps/cli/dist/bin/maia.payload.meta.json";
  const empty = createRoot(context);
  assert.match(unavailableBecause(empty), /maia\.mjs is missing/u);
  const missing = createRoot(context);
  put(missing, "apps/cli/dist/bin/maia.mjs", cliText);
  assert.match(
    unavailableBecause(missing),
    /maia\.payload\.meta\.json is missing/u,
  );
  const broken = createRoot(context);
  putCli(broken);
  put(broken, sidecar, "not json");
  assert.match(unavailableBecause(broken), /is not JSON/u);
  const wrongSchema = createRoot(context);
  putCli(wrongSchema);
  put(wrongSchema, sidecar, '{"schema":"other","fileBytes":1234}');
  assert.match(
    unavailableBecause(wrongSchema),
    /does not hold maia\.standalone-payload\/v1/u,
  );
});

void test("fails closed when the CLI's payload sizes describe another build or do not add up", (context) => {
  const stale = createRoot(context);
  putCli(stale);
  put(stale, "apps/cli/dist/bin/maia.mjs", "y".repeat(1234));
  assert.match(
    unavailableBecause(stale),
    /describes another build/u,
    "a file of the same length is another build",
  );
  const longer = createRoot(context);
  putCli(longer);
  put(longer, "apps/cli/dist/bin/maia.mjs", "x".repeat(1235));
  assert.match(unavailableBecause(longer), /describes another build/u);
  const falseCounts = createRoot(context);
  putCli(falseCounts, { fileBytes: 5, loaderBytes: 1, payloadBytes: 1 });
  assert.match(unavailableBecause(falseCounts), /describes another build/u);
  const inconsistent = createRoot(context);
  putCli(inconsistent, { loaderBytes: 1, payloadBytes: 1 });
  assert.match(unavailableBecause(inconsistent), /do not add up/u);
});

void test("measures built standalone bundles, or says how to build them", (context) => {
  const root = createRoot(context);
  putCli(root);
  assert.deepEqual(standaloneSizes(root), [
    { metric: "cli.standalone.bytes", value: 934 },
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
