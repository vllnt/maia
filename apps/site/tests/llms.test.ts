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

void test("llms text is generated from the typed page catalog", () => {
  assert.match(llmsText, /^# Maia OS$/mu);
  assert.match(llmsText, /^> Maia OS is a local-first/mu);
  assert.match(llmsText, /Release status: Coming soon \(pre-release\)\./u);
  assert.match(llmsText, /marketing and public-documentation presentation/u);
  assert.match(
    llmsText,
    /implemented, source-implemented candidate, planned, unsupported, and deprecated/u,
  );
  assert.match(llmsText, /^## Documentation$/mu);
  assert.match(llmsText, /^## Source$/mu);
  assert.match(llmsText, /public source access is not available yet/u);
  documentationPages.forEach((page) => {
    const link = `- [${page.title}](${siteOrigin}${page.href}):`;
    assert.equal(llmsText.includes(link), true, link);
  });
});

void test("llms.txt response preserves content and cache contract", async () => {
  const response = createLlmsResponse();
  assert.equal(await response.text(), llmsText);
  assert.equal(response.headers.get("content-type"), llmsContentType);
  assert.equal(
    response.headers.get("cache-control"),
    "public, max-age=3600, s-maxage=86400",
  );
});

void test("static public llms.txt duplicate is absent", () => {
  assert.equal(existsSync(resolve(root, "public/llms.txt")), false);
});

void test("App Router llms route delegates to the package-backed response", () => {
  const route = readFileSync(resolve(root, "app/llms.txt/route.ts"), "utf8");
  const implementation = readFileSync(
    resolve(root, "lib/llms-text.ts"),
    "utf8",
  );
  assert.match(route, /createLlmsResponse as GET/u);
  assert.match(implementation, /generateLlmsText/u);
});
