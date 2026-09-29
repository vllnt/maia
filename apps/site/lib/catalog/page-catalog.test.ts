import assert from "node:assert/strict";
import test from "node:test";

import { siteDescription, siteName } from "../site-config/index.ts";

import { documentationPages } from "./content-catalog.ts";
import {
  documentationIndexPage,
  homePage,
  publicPages,
} from "./page-catalog.ts";

void test("home page reuses the site identity", () => {
  assert.deepEqual(homePage, {
    description: siteDescription,
    href: "/",
    title: siteName,
  });
  assert.equal(documentationIndexPage.href, "/docs");
});

void test("public pages list home, docs index, then documentation in order", () => {
  assert.deepEqual(
    publicPages.map((page) => page.href),
    ["/", "/docs", ...documentationPages.map((page) => page.href)],
  );
  documentationPages.forEach((page, index) => {
    assert.deepEqual(publicPages[index + 2], {
      description: page.summary,
      href: page.href,
      title: page.title,
    });
  });
  assert.equal(
    new Set(publicPages.map((page) => page.href)).size,
    publicPages.length,
  );
});
