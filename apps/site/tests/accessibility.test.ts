import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { documentationPages } from "../lib/content-catalog.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

void test("root layout exposes language, skip link, and main landmark", () => {
  const layout = readFileSync(resolve(root, "app/layout.tsx"), "utf8");
  const skip = readFileSync(
    resolve(root, "components/site-skip-link.tsx"),
    "utf8",
  );
  assert.match(layout, /lang="en"/u);
  assert.match(layout, /<main[^>]*id="main"/u);
  assert.match(layout, /SiteSkipLink/u);
  assert.match(skip, /href="#main"/u);
  assert.match(skip, /Skip to content/u);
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

void test("interactive copy avoids banned labels", () => {
  const hero = readFileSync(resolve(root, "components/home-hero.tsx"), "utf8");
  assert.doesNotMatch(hero, /Click here|Submit|Sign up to learn more/u);
});

void test("static architecture notice is not an alert", () => {
  const hero = readFileSync(resolve(root, "components/home-hero.tsx"), "utf8");
  assert.match(hero, /<aside/u);
  assert.doesNotMatch(hero, /role="alert"/u);
  assert.doesNotMatch(hero, /\bBanner\b/u);
});

void test("static docs notices are semantic asides, not Callout alerts", () => {
  const notice = readFileSync(
    resolve(root, "components/site-notice.tsx"),
    "utf8",
  );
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
