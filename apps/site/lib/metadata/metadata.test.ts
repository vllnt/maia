import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { documentationPages, publicPages } from "../catalog/index.ts";
import { siteOrigin } from "../site-config/index.ts";

import { createDocumentationMetadata } from "./documentation-metadata.ts";
import { createPageMetadata, socialImage } from "./site-metadata.ts";
import {
  createDocumentationStructuredData,
  documentationIndexStructuredData,
  serializeStructuredData,
  websiteStructuredData,
} from "./structured-data.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

void test("every public page has unique self-referencing metadata", () => {
  const canonicals = new Set<string>();
  const descriptions = new Set<string>();

  publicPages.forEach((page) => {
    const metadata = createPageMetadata({
      description: page.description,
      path: page.href,
      title: page.title,
    });
    const expectedCanonical =
      page.href === "/" ? siteOrigin : `${siteOrigin}${page.href}`;
    assert.equal(metadata.alternates?.canonical, expectedCanonical);
    assert.equal(metadata.openGraph?.url, expectedCanonical);
    assert.equal(metadata.openGraph?.description, page.description);
    assert.equal(metadata.twitter?.description, page.description);
    assert.deepEqual(metadata.robots, { follow: true, index: true });
    canonicals.add(expectedCanonical);
    descriptions.add(page.description);
  });

  assert.equal(canonicals.size, publicPages.length);
  assert.equal(descriptions.size, publicPages.length);
});

void test("social metadata uses one local large image", () => {
  assert.equal(socialImage.url, `${siteOrigin}/opengraph-image`);
  assert.equal(socialImage.width, 1200);
  assert.equal(socialImage.height, 630);
  assert.match(socialImage.alt, /Maia OS/u);

  publicPages.forEach((page) => {
    const metadata = createPageMetadata({
      description: page.description,
      path: page.href,
      title: page.title,
    });
    assert.deepEqual(metadata.twitter, {
      card: "summary_large_image",
      description: page.description,
      images: [socialImage.url],
      title:
        page.href === "/"
          ? "Maia OS — One local node for durable AI work."
          : `${page.title} — Maia OS`,
    });
  });
});

void test("social image reflects the private pre-release posture", () => {
  const image = readFileSync(resolve(root, "app/opengraph-image.tsx"), "utf8");
  assert.match(image, /Private pre-release · Local first/u);
  assert.doesNotMatch(image, />Open source/u);
});

void test("catalog descriptions are suitable for search snippets", () => {
  publicPages.forEach((page) => {
    assert.ok(page.description.length >= 50, page.href);
    assert.ok(page.description.length <= 180, page.href);
  });
});

void test("structured data describes only truthful public resources", () => {
  assert.equal(websiteStructuredData["@type"], "WebSite");
  assert.equal(documentationIndexStructuredData["@type"], "CollectionPage");
  const concepts = createDocumentationStructuredData("concepts");
  const [article, breadcrumbs] = concepts;
  assert.ok(article);
  assert.ok(breadcrumbs);
  assert.equal(article["@type"], "TechArticle");
  assert.equal(breadcrumbs["@type"], "BreadcrumbList");
  const serialized = serializeStructuredData(concepts);
  assert.doesNotMatch(serialized, /SoftwareApplication/u);
  assert.doesNotMatch(serialized, /<script/iu);
});

void test("documentation metadata derives from the catalog entry", () => {
  documentationPages.forEach((page) => {
    assert.deepEqual(
      createDocumentationMetadata(page.slug),
      createPageMetadata({
        description: page.summary,
        path: page.href,
        title: page.title,
      }),
    );
  });
});
