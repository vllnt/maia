import assert from "node:assert/strict";
import test from "node:test";

import { Option } from "effect";

import {
  listQueryParameters,
  MAX_QUERY_TEXT,
  parentRoute,
  parseListQuery,
  routePath,
  updateListQuery,
} from "./routes.js";

void test("list state reads from the URL and falls back on anything unknown", () => {
  assert.deepEqual(parseListQuery({}), { page: 1, q: "" });
  assert.deepEqual(parseListQuery({ page: "3", q: "api", state: "active" }), {
    page: 3,
    q: "api",
    state: "active",
  });
  assert.deepEqual(
    parseListQuery({ page: ["2", "9"], q: ["first"], state: "running" }),
    { page: 2, q: "first" },
  );
  assert.deepEqual(
    ["0", "-1", "abc", "1e9999", "2.5x"].map(
      (page) => parseListQuery({ page }).page,
    ),
    [1, 1, 1, 1, 2],
  );
  assert.equal(
    parseListQuery({ q: "x".repeat(MAX_QUERY_TEXT + 50) }).q.length,
    MAX_QUERY_TEXT,
  );
});

void test("every list state has one canonical URL", () => {
  assert.deepEqual(listQueryParameters({ page: 1, q: "  " }), {});
  assert.deepEqual(
    listQueryParameters({ page: 2, q: "api", state: "settled" }),
    {
      page: "2",
      q: "api",
      state: "settled",
    },
  );
  const query = { page: 4, q: "deploy", state: "attention" } as const;
  assert.deepEqual(
    parseListQuery(listQueryParameters(query)),
    query,
    "parsing the parameters returns the same state",
  );
});

void test("a new search or filter returns to page one; paging keeps the rest", () => {
  const query = { page: 3, q: "api", state: "active" } as const;
  assert.deepEqual(updateListQuery(query, { page: 4 }), { ...query, page: 4 });
  assert.deepEqual(updateListQuery(query, { q: "web" }), {
    page: 1,
    q: "web",
    state: "active",
  });
  assert.deepEqual(updateListQuery(query, { state: "all" }), {
    page: 1,
    q: "api",
  });
  assert.deepEqual(updateListQuery(query, { q: "api" }), query);
});

void test("paths are canonical and IDs are encoded", () => {
  assert.equal(routePath({ name: "home" }), "/");
  assert.equal(routePath({ name: "attention" }), "/attention");
  assert.equal(
    routePath({ name: "project", projectId: "project_1" }, { page: 2 }),
    "/p/project_1?page=2",
  );
  assert.equal(
    routePath({ name: "session", sessionId: "a/b c" }),
    "/s/a%2Fb%20c",
  );
  assert.equal(
    routePath({ name: "sessions" }, { q: "x y", state: "active" }),
    "/sessions?q=x+y&state=active",
  );
  assert.equal(routePath({ name: "settings" }), "/settings");
  assert.equal(
    routePath({ name: "settings", section: "keyboard" }),
    "/settings?section=keyboard",
  );
});

void test("back without history leads to the parent the portfolio knows", () => {
  const context = {
    projectOf: (sessionId: string) =>
      sessionId === "session_1" ? Option.some("project_1") : Option.none(),
    workspacesOf: (projectId: string) =>
      projectId === "project_1" ? ["workspace_1"] : ["w_a", "w_b"],
  };
  assert.deepEqual(
    parentRoute({ name: "session", sessionId: "session_1" }, context),
    { name: "project", projectId: "project_1" },
  );
  assert.deepEqual(
    parentRoute({ name: "session", sessionId: "gone" }, context),
    { name: "home" },
  );
  assert.deepEqual(
    parentRoute({ name: "project", projectId: "project_1" }, context),
    { name: "workspace", workspaceId: "workspace_1" },
  );
  assert.deepEqual(
    parentRoute({ name: "project", projectId: "shared" }, context),
    { name: "home" },
    "a Project in two Workspaces has no single parent",
  );
  assert.deepEqual(parentRoute({ name: "nodes" }, context), { name: "home" });
  assert.deepEqual(
    parentRoute({ name: "settings", section: "keyboard" }, context),
    { name: "settings" },
  );
  assert.deepEqual(parentRoute({ name: "settings" }, context), {
    name: "home",
  });
});
