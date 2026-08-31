import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { siteBundleBudget } from "../../lib/bundle-budget.ts";
import { forbiddenRuntimePatterns } from "../../lib/security-headers.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const nextDirectory = resolve(root, ".next");

const collectFiles = (
  directory: string,
  extensions: readonly string[],
): readonly string[] => {
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return collectFiles(path, extensions);
    }
    return extensions.includes(extname(entry.name)) ? [path] : [];
  });
};

void test("production output exists for built-output checks", () => {
  assert.equal(
    existsSync(nextDirectory),
    true,
    "run pnpm --filter @maiaos/site build before test:built",
  );
});

void test("built client-reference manifests have no UI client islands", () => {
  const manifests = collectFiles(join(nextDirectory, "server"), [".js"]).filter(
    (file) => file.endsWith("client-reference-manifest.js"),
  );
  assert.notEqual(manifests.length, 0, "expected App Router client manifests");
  manifests.forEach((file) => {
    const source = readFileSync(file, "utf8");
    siteBundleBudget.forbiddenClientModuleSubstrings.forEach((needle) => {
      assert.equal(source.includes(needle), false, `${file} -> ${needle}`);
    });
    assert.doesNotMatch(source, /apps\/site\/.*["']use client["']/u);
  });
});

void test("built static chunks stay inside the site bundle budget", () => {
  const chunks = collectFiles(join(nextDirectory, "static/chunks"), [
    ".js",
  ]).filter((file) => !file.includes("/media/"));
  assert.notEqual(chunks.length, 0, "expected production JS chunks");
  let total = 0;
  chunks.forEach((file) => {
    const size = statSync(file).size;
    total += size;
    assert.ok(
      size <= siteBundleBudget.maximumSingleChunkBytes,
      `${file} is ${String(size)} bytes`,
    );
  });
  assert.ok(
    total <= siteBundleBudget.maximumStaticChunkBytes,
    `static chunk total is ${String(total)} bytes`,
  );
});

void test("built output does not request third-party runtime hosts", () => {
  const files = [
    ...collectFiles(join(nextDirectory, "static"), [".css", ".js", ".html"]),
    ...collectFiles(join(nextDirectory, "server"), [".js", ".html"]),
  ];
  assert.notEqual(files.length, 0);
  files.forEach((file) => {
    const source = readFileSync(file, "utf8");
    forbiddenRuntimePatterns.forEach((pattern) => {
      assert.equal(source.includes(pattern), false, `${file} -> ${pattern}`);
    });
    assert.doesNotMatch(source, /next\/font\/google/u);
  });
});
