import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const collectSource = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return collectSource(path);
    }
    return [".ts", ".tsx"].includes(extname(entry.name)) &&
      !entry.name.endsWith(".test.ts")
      ? [path]
      : [];
  });

void test("site source has no React client islands or next/link", () => {
  const files = [
    ...collectSource(join(root, "app")),
    ...collectSource(join(root, "components")),
    ...collectSource(join(root, "lib")),
  ];
  const islands = files.filter((file) =>
    readFileSync(file, "utf8").includes('"use client"'),
  );
  const nextLinks = files.filter((file) =>
    /from ["']next\/link["']/u.test(readFileSync(file, "utf8")),
  );
  assert.deepEqual(islands, []);
  assert.deepEqual(nextLinks, []);
});

void test("site source does not import client Banner, Separator, or Callout", () => {
  const files = [
    ...collectSource(join(root, "app")),
    ...collectSource(join(root, "components")),
    ...collectSource(join(root, "content")),
    ...collectSource(join(root, "lib")),
    resolve(root, "mdx-components.tsx"),
  ];
  files.forEach((file) => {
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, /\bBanner\b/u);
    assert.doesNotMatch(source, /\bSeparator\b/u);
    assert.doesNotMatch(source, /\bCallout\b/u);
    assert.doesNotMatch(source, /role="alert"/u);
  });
});
