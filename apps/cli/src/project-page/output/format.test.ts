import assert from "node:assert/strict";
import test from "node:test";

import { AT, HISTORY, HOME, PROJECT, SHOWN } from "../testing/fixture.js";

import { formatProjectPageResult } from "./format.js";

const shown = formatProjectPageResult({
  command: "project.page.show",
  result: SHOWN,
});

void test("a shown page names its revision, when it changed and which Agent's Session changed it", () => {
  assert.match(shown, /^Title: +Home\n/u);
  assert.match(shown, /\nRevision: +3\n/u);
  assert.match(shown, /\nUpdated: +2026-12-05T10:15:00\.000Z\n/u);
  assert.match(
    shown,
    /\nBy: +agent release-keeper via session session_keeper via person person_owner\n/u,
  );
});

void test("each block shows its id, type, revision, keeper and purpose, then its body as text", () => {
  assert.match(
    shown,
    /\nblk_about\tmarkdown\trevision 1\tkept by person:person_owner\n {2}What the Project is for\.\n {2}Ship the CLI\.\n {2}Keep it\uFFFD small\.\n/u,
  );
  assert.match(shown, /\n {2}yellow\tChecks\t2 open\n/u);
  assert.match(shown, /\n {2}green\tRelease\thttps:\/\/example\.com\/r\n/u);
  assert.match(shown, /\n {2}Name\tCount\n {2}open PRs\t4\n/u);
  assert.match(
    shown,
    /\n {2}92 %\tmeasured 2026-12-05T10:15:00\.000Z\tfresh for PT1H\n/u,
  );
  assert.match(shown, /\n {2}Docs\thttps:\/\/example\.com\/docs\n/u);
  assert.match(shown, /\n {2}Live: session\.list, shown as sessions\.\n$/u);
});

void test("a metric nobody measured yet says so", () => {
  const text = formatProjectPageResult({
    command: "project.page.show",
    result: {
      ...SHOWN,
      page: {
        ...HOME,
        blocks: [
          {
            body: {},
            id: "blk_coverage",
            keeper: "node",
            purpose: "Test coverage.",
            revision: "1",
            type: "metric",
          },
        ],
      },
    },
  });
  assert.match(text, /\n {2}Not measured yet\.\n$/u);
});

void test("a list has one aligned row per page, and says when there is none", () => {
  const { blocks: _blocks, ...summary } = HOME;
  const listed = formatProjectPageResult({
    command: "project.page.list",
    result: {
      method: "project.page.list",
      pages: [summary],
      projectId: PROJECT,
    },
  });
  assert.match(listed, /^SLUG +TITLE +STATE +REVISION +UPDATED +PAGE\n/u);
  assert.match(
    listed,
    /\nhome +Home +active +3 +2026-12-05T10:15:00\.000Z +project_01\n$/u,
  );
  assert.equal(
    formatProjectPageResult({
      command: "project.page.list",
      result: { method: "project.page.list", pages: [], projectId: PROJECT },
    }),
    "No pages.\n",
  );
});

void test("history lists the newest revision first, who made each, and where the next page starts", () => {
  const text = formatProjectPageResult({
    command: "project.page.history",
    result: HISTORY,
  });
  const lines = text.split("\n");
  assert.match(lines[0] ?? "", /^REVISION +AT +OPERATION +BY +CHANGE$/u);
  assert.match(
    lines[1] ?? "",
    /^3 +2026-12-05T10:15:00\.000Z +project\.page\.patch +agent release-keeper via session session_keeper via person person_owner +Set blk_coverage and blk_status\.$/u,
  );
  assert.match(
    lines[2] ?? "",
    new RegExp(`^2 +${AT.replaceAll(".", "\\.")} `, "u"),
  );
  assert.equal(lines.at(-2), "next: --before 2");
});
