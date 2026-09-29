import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { documentationPages } from "../../lib/catalog/index.ts";

const scope = dirname(fileURLToPath(import.meta.url));
const root = resolve(scope, "../..");

const readSource = (name: string): string =>
  readFileSync(resolve(scope, `${name}.tsx`), "utf8");

void test("static docs notices are semantic asides, not Callout alerts", () => {
  const notice = readSource("site-notice");
  assert.match(notice, /<aside/u);
  assert.doesNotMatch(notice, /role="alert"/u);
  assert.doesNotMatch(notice, /\bCallout\b/u);
  documentationPages.forEach((page) => {
    const body = readFileSync(
      resolve(root, "content/docs", `${page.slug}.mdx`),
      "utf8",
    );
    assert.match(body, /<SiteNotice /u);
    assert.doesNotMatch(body, /\bCallout\b/u);
    assert.doesNotMatch(body, /role="alert"/u);
  });
});

void test("documentation nav lists the catalog and marks the current page", () => {
  const nav = readSource("documentation-nav");
  assert.match(nav, /<nav aria-label="Documentation"/u);
  assert.match(nav, /documentationPages\.map/u);
  assert.match(nav, /aria-current=\{currentHref === page\.href/u);
});

void test("documentation article embeds structured data and sibling links", () => {
  const article = readSource("documentation-article");
  assert.match(article, /serializeStructuredData\(structuredData\)/u);
  assert.match(article, /type="application\/ld\+json"/u);
  assert.match(article, /documentationSibling\(slug\)/u);
  assert.match(article, /<DocumentationNav currentHref=/u);
});

void test("status badge derives its tone from the status label", () => {
  const badge = readSource("status-badge");
  assert.match(badge, /tone=\{toneForStatus\(status\)\}/u);
  assert.match(badge, /label=\{status\}/u);
});
