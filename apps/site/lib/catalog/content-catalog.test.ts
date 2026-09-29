import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  adjacentConcerns,
  blockedCandidateCommands,
  callableFoundationCommands,
  type DocumentationPage,
  documentationPages,
  documentationSibling,
  findDocumentationPage,
  foundationStages,
  plannedFamilies,
  productSurfaces,
  statusVocabulary,
} from "./content-catalog.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const readDocument = (slug: string): string =>
  readFileSync(resolve(root, "content/docs", `${slug}.mdx`), "utf8");

void test("status vocabulary matches AGENTS labels", () => {
  assert.deepEqual([...statusVocabulary].toSorted(), [
    "deprecated",
    "implemented",
    "planned",
    "source-implemented candidate",
    "unsupported",
  ]);
  assert.equal(statusVocabulary.includes("release-qualified" as never), false);
});

void test("docs catalog matches the public routes", () => {
  assert.deepEqual(
    documentationPages.map((page) => page.href),
    [
      "/docs/concepts",
      "/docs/getting-started",
      "/docs/node",
      "/docs/protocol",
      "/docs/sdk",
      "/docs/cli",
      "/docs/surfaces",
    ],
  );
});

void test("every docs page carries required status language", () => {
  documentationPages.forEach((page) => {
    const body = readDocument(page.slug);
    assert.match(body, /implemented|planned|source-implemented candidate/u);
    assert.match(body, /not /iu);
  });
});

void test("getting started qualifies private repository access", () => {
  const body = readDocument("getting-started");
  assert.match(body, /private during pre-release/u);
  assert.match(body, /If you have repository access/u);
  assert.match(body, /packages\/README\.md#development/u);
});

void test("CLI notes point at canonical component and roadmap authority", () => {
  const body = readDocument("cli");
  assert.match(body, /apps\/cli\/README\.md/u);
  assert.match(body, /ROADMAP\.md#2-cli-and-sdk/u);
  assert.match(body, /maia help --json/u);
});

void test("foundation pages point at their canonical README owners", () => {
  assert.match(readDocument("node"), /services\/node\/README\.md/u);
  assert.match(readDocument("protocol"), /packages\/protocol\/README\.md/u);
  assert.match(readDocument("sdk"), /packages\/sdk\/README\.md/u);
  assert.match(readDocument("surfaces"), /docs\/maia-agent\/architecture\.md/u);
  assert.match(readDocument("surfaces"), /docs\/clients\/architecture\.md/u);
});

void test("product surfaces page states planned status for every surface", () => {
  const body = readDocument("surfaces");
  [
    "CLI and minimal TUI",
    "Agents and Agent Sessions",
    "Routines",
    "Skills",
    "Live observability",
    "Desktop and mobile cockpit",
    "Adapters",
    "Capacity and execution",
  ].forEach((name) => {
    assert.match(body, new RegExp(name, "u"));
  });
  assert.match(body, /Status: planned/u);
  assert.doesNotMatch(body, /Agent Sessions are implemented/u);
});

void test("docs do not claim planned surfaces are enabled", () => {
  const forbidden = [
    "Skills are implemented",
    "Agent Sessions are implemented",
    "Swarm is implemented",
    "Routines are implemented",
    "Desktop is release-qualified",
  ];
  const bodies = documentationPages
    .map((page) => readDocument(page.slug))
    .join("\n");
  forbidden.forEach((phrase) => {
    assert.equal(bodies.includes(phrase), false, phrase);
  });
});

void test("command catalogs stay partitioned by status", () => {
  callableFoundationCommands.forEach((command) => {
    assert.equal(command.status, "source-implemented candidate");
    assert.match(command.summary, /current evidence|Source-callable/u);
  });
  blockedCandidateCommands.forEach((command) => {
    assert.equal(command.status, "source-implemented candidate");
    assert.match(command.summary, /Blocked|Not enabled|unavailable/u);
  });
  plannedFamilies.forEach((command) => {
    assert.equal(command.status, "planned");
  });
  productSurfaces.forEach((surface) => {
    assert.equal(surface.status, "planned");
  });
  adjacentConcerns.forEach((concern) => {
    assert.equal(concern.status, "planned");
  });
});

void test("callable foundation is the complete current evidence set", () => {
  assert.deepEqual(
    callableFoundationCommands.map((command) => command.name),
    [
      "maia help",
      "maia status",
      "maia version",
      "maia project add",
      "maia project list",
      "maia project show",
      "maia workspace list",
      "maia workspace show",
      "maia workspace repo add",
      "maia receipt list",
      "maia receipt show",
      "maia runtime probe codex",
      "maia session create",
      "maia session list",
      "maia session show",
      "maia session events",
    ],
  );
});

void test("documentation pages are found by slug and unknown slugs fail", () => {
  documentationPages.forEach((page) => {
    assert.equal(findDocumentationPage(page.slug), page);
    assert.equal(page.href, `/docs/${page.slug}`);
  });
  assert.throws(
    () => findDocumentationPage("missing" as DocumentationPage["slug"]),
    /Unknown documentation page: missing/u,
  );
});

void test("documentation siblings follow catalog order without wrapping", () => {
  const first = documentationPages[0];
  const second = documentationPages[1];
  const last = documentationPages.at(-1);
  const beforeLast = documentationPages.at(-2);
  assert.ok(first && second && last && beforeLast);
  assert.deepEqual(documentationSibling(first.slug), {
    next: second,
    previous: undefined,
  });
  assert.deepEqual(documentationSibling(second.slug), {
    next: documentationPages[2],
    previous: first,
  });
  assert.deepEqual(documentationSibling(last.slug), {
    next: undefined,
    previous: beforeLast,
  });
});

void test("foundation stages link only to catalogued documentation", () => {
  const hrefs = new Set<string>(documentationPages.map((page) => page.href));
  assert.deepEqual(
    foundationStages.map((stage) => stage.name),
    ["maia-node", "protocol", "@maiaos/sdk", "maia CLI", "scenario"],
  );
  foundationStages.forEach((stage) => {
    assert.equal(hrefs.has(stage.href), true, stage.href);
  });
});
