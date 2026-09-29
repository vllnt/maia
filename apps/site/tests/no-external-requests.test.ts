import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { forbiddenRuntimePatterns } from "../lib/runtime-policy/index.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const collectText = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return collectText(path);
    }
    return [".css", ".mdx", ".mjs", ".ts", ".tsx"].includes(extname(entry.name))
      ? [path]
      : [];
  });

void test("source does not request third-party runtime hosts", () => {
  const files = [
    ...collectText(join(root, "app")),
    ...collectText(join(root, "components")),
    ...collectText(join(root, "content")),
    ...collectText(join(root, "lib")),
    resolve(root, "next.config.ts"),
    resolve(root, "mdx-components.tsx"),
  ].filter((file) => !file.endsWith("security-headers.ts"));
  files.forEach((file) => {
    const source = readFileSync(file, "utf8");
    forbiddenRuntimePatterns.forEach((pattern) => {
      assert.equal(source.includes(pattern), false, `${file} -> ${pattern}`);
    });
    assert.doesNotMatch(source, /next\/font\/google/u);
  });
});
