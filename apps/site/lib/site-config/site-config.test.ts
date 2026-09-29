import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  canonicalSourceLinks,
  githubRepository,
  siteOrigin,
  siteRelease,
  sourceRepositoryUrl,
} from "./site-config.ts";

const scope = dirname(fileURLToPath(import.meta.url));

void test("release posture remains explicitly pre-release", () => {
  assert.equal(siteRelease.phase, "pre-release");
  assert.equal(siteRelease.label, "Coming soon");
  assert.match(
    siteRelease.availability,
    /no production release is available yet/u,
  );
  assert.deepEqual(siteRelease.primaryAction, {
    href: "/docs",
    label: "Read the docs",
  });
});

void test("repository star count stays optional and absent while private", () => {
  const source = readFileSync(resolve(scope, "site-config.ts"), "utf8");
  assert.match(source, /readonly starCount\?: number/u);
  assert.equal(githubRepository.starCount, undefined);
  assert.equal(githubRepository.url, sourceRepositoryUrl);
});

void test("canonical source links stay inside the source repository", () => {
  assert.equal(siteOrigin, "https://maia-os.vllnt.com");
  Object.entries(canonicalSourceLinks).forEach(([name, href]) => {
    assert.equal(href.startsWith(sourceRepositoryUrl), true, name);
  });
  assert.equal(canonicalSourceLinks.repository, sourceRepositoryUrl);
});
