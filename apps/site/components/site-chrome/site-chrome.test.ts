import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scope = dirname(fileURLToPath(import.meta.url));

const readSource = (name: string): string =>
  readFileSync(resolve(scope, `${name}.tsx`), "utf8");

void test("skip link targets the main landmark", () => {
  const skip = readSource("site-skip-link");
  assert.match(skip, /href="#main"/u);
  assert.match(skip, /Skip to content/u);
});

void test("repository link is honest about the private star count", () => {
  const repositoryLink = readSource("github-repository-link");
  assert.match(repositoryLink, /Star count unavailable/u);
  assert.match(repositoryLink, /href=\{githubRepository\.url\}/u);
  assert.match(repositoryLink, /rel="noreferrer noopener"/u);
  assert.match(repositoryLink, /aria-hidden="true"/u);
});

void test("header and footer expose labelled navigation", () => {
  const header = readSource("site-header");
  const footer = readSource("site-footer");
  assert.match(header, /<nav aria-label="Primary">/u);
  assert.match(header, /href="\/docs"/u);
  assert.match(header, /<GitHubRepositoryLink \/>/u);
  assert.match(footer, /<nav aria-label="Explore Maia OS">/u);
  assert.match(footer, /<nav aria-label="Private repository references">/u);
  assert.match(footer, /\{siteRelease\.availability\}/u);
});
