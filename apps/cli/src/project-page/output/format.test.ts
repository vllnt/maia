import assert from "node:assert/strict";
import test from "node:test";

import * as Option from "effect/Option";

import { AT, HISTORY, HOME, PROJECT, SHOWN } from "../testing/fixture.js";

import { formatProjectPageResult } from "./format.js";

const shown = formatProjectPageResult({
  command: "project.page.show",
  result: SHOWN,
});

void test("a shown page names its revision, when it changed and which Session changed it, by name", () => {
  assert.match(shown, /^Title: +Home\n/u);
  assert.match(shown, /\nRevision: +3\n/u);
  assert.match(shown, /\nUpdated: +2026-12-05T10:15:00\.000Z\n/u);
  assert.match(shown, /\nBy: +Release notes via routine Nightly digest\n/u);
  assert.doesNotMatch(shown, /session_keeper|routine_nightly/u);
});

void test("an actor an older Node sent without a name reads as its kinds and ids", () => {
  const { name: _name, ...unnamed } = SHOWN.page.updatedBy;
  assert.match(
    formatProjectPageResult({
      command: "project.page.show",
      result: { ...SHOWN, page: { ...SHOWN.page, updatedBy: unnamed } },
    }),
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
  assert.match(
    shown,
    /\n {2}Live: session\.list, shown as sessions\. Refused: role_denied\.\n$/u,
  );
});

void test("a live block lists the rows the Node read, and a stale metric says so", () => {
  const text = formatProjectPageResult({
    command: "project.page.show",
    result: {
      ...SHOWN,
      live: {
        ["blk_sessions"]: {
          result: {
            items: [
              {
                budget: Option.getOrNull(Option.none()),
                dod: { done: 1, total: 2 },
                revision: "1",
                sessionId: "session_child",
                setAt: AT,
                state: "active",
                text: "Ship the page.",
                version: 1,
              },
            ],
            method: "goal.list",
            projectId: PROJECT,
          },
        },
      },
      metrics: { ["blk_coverage"]: { stale: true } },
    },
  });
  assert.match(
    text,
    /\n {2}Live: session\.list, shown as sessions\.\n {2}active\tsession_child\t1\/2 done\tShip the page\.\n$/u,
  );
  assert.match(text, /\tfresh for PT1H\tstale\n/u);
});

void test("a live block whose read returned no rows says so", () => {
  const text = formatProjectPageResult({
    command: "project.page.show",
    result: {
      ...SHOWN,
      live: {
        ["blk_sessions"]: {
          result: { items: [], method: "goal.list", projectId: PROJECT },
        },
      },
    },
  });
  assert.match(text, /\n {2}No rows\.\n$/u);
});

void test("a metric nobody measured yet says so, and the Node's stale mark adds nothing to it", () => {
  const text = formatProjectPageResult({
    command: "project.page.show",
    result: {
      ...SHOWN,
      live: {},
      metrics: { ["blk_coverage"]: { stale: true } },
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
    /^3 +2026-12-05T10:15:00\.000Z +project\.page\.patch +Release notes via routine Nightly digest +Set blk_coverage and blk_status\.$/u,
  );
  assert.match(
    lines[2] ?? "",
    new RegExp(`^2 +${AT.replaceAll(".", "\\.")} `, "u"),
  );
  assert.equal(lines.at(-2), "next: --before 2");
});
