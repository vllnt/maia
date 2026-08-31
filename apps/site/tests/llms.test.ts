import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { documentationPages } from "../lib/content-catalog.ts";
import {
  createLlmsResponse,
  llmsContentType,
  llmsText,
} from "../lib/llms-text.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const siteOrigin = "https://maia-os.vllnt.com";

void test("llms text is derived from the typed catalog", () => {
  assert.match(llmsText, /# Maia OS/u);
  assert.match(llmsText, /presentation only/u);
  assert.match(
    llmsText,
    /implemented, source-implemented candidate, planned,/u,
  );
  assert.match(llmsText, /unsupported, and deprecated/u);
  assert.doesNotMatch(llmsText, /release-qualified/u);
  documentationPages.forEach((page) => {
    const line = `- [${page.title}](${siteOrigin}${page.href}): ${page.summary}`;
    assert.equal(llmsText.includes(line), true, line);
  });
  assert.match(llmsText, /services\/node\/README\.md/u);
  assert.match(llmsText, /packages\/protocol\/README\.md/u);
  assert.match(llmsText, /packages\/sdk\/README\.md/u);
  assert.match(llmsText, /apps\/cli\/README\.md/u);
});

void test("llms.txt route body equals the typed catalog text", async () => {
  const response = createLlmsResponse();
  assert.equal(await response.text(), llmsText);
  assert.equal(response.headers.get("content-type"), llmsContentType);
});

void test("static public llms.txt duplicate is absent", () => {
  assert.equal(existsSync(resolve(root, "public/llms.txt")), false);
});

void test("App Router llms route uses the typed catalog response", () => {
  const route = readFileSync(resolve(root, "app/llms.txt/route.ts"), "utf8");
  assert.match(route, /createLlmsResponse as GET/u);
});
