import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { documentationPages } from "../lib/catalog/index.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

void test("root layout exposes language, skip link, and main landmark", () => {
  const layout = readFileSync(resolve(root, "app/layout.tsx"), "utf8");
  assert.match(layout, /lang="en"/u);
  assert.match(layout, /<main[^>]*id="main"/u);
  assert.match(layout, /SiteSkipLink/u);
});

void test("each MDX document has exactly one title heading", () => {
  documentationPages.forEach((page) => {
    const body = readFileSync(
      resolve(root, "content/docs", `${page.slug}.mdx`),
      "utf8",
    );
    const headings = body.match(/^# /gmu) ?? [];
    assert.equal(headings.length, 1, page.slug);
  });
});
