import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scope = dirname(fileURLToPath(import.meta.url));

const readSource = (name: string): string =>
  readFileSync(resolve(scope, `${name}.tsx`), "utf8");

void test("homepage exposes an honest pre-release status and clear actions", () => {
  const hero = readSource("home-hero");
  assert.match(hero, /primaryAction\.label/u);
  assert.match(hero, /GitHubRepositoryLink/u);
  assert.doesNotMatch(hero, /Click here|Submit|Sign up to learn more/u);
});

void test("static release notice is an aside rather than an alert", () => {
  const hero = readSource("home-hero");
  assert.match(hero, /<aside/u);
  assert.doesNotMatch(hero, /role="alert"/u);
  assert.doesNotMatch(hero, /\bBanner\b/u);
});

void test("home sections are labelled landmarks with anchor targets", () => {
  (
    [
      ["home-principles", "principles"],
      ["home-foundation", "architecture"],
      ["home-status", "status"],
    ] as const
  ).forEach(([name, id]) => {
    const section = readSource(name);
    assert.match(section, new RegExp(`aria-labelledby="${id}-title"`, "u"));
    assert.match(section, new RegExp(`id="${id}"`, "u"));
    assert.match(section, new RegExp(`id="${id}-title"`, "u"));
  });
});

void test("foundation pipeline renders the catalogued stages", () => {
  const pipeline = readSource("foundation-pipeline");
  const foundation = readSource("home-foundation");
  assert.match(pipeline, /foundationStages\.map/u);
  assert.match(pipeline, /<ol aria-label="Foundation chain"/u);
  assert.match(foundation, /<FoundationPipeline \/>/u);
});
