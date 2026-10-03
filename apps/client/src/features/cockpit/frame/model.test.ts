import assert from "node:assert/strict";
import test from "node:test";

import { emptyPortfolioIndex } from "@maiaos/client-core/cockpit";

import {
  coverageNotice,
  DESTINATIONS,
  nodeFilterNotice,
  scopeChoices,
  scopeKeyOf,
  TOP_LEVEL,
} from "./model.ts";

void test("the scope menu lists all Workspaces, then each by name, by route", () => {
  const index = {
    ...emptyPortfolioIndex("local"),
    workspaces: new Map([
      ["c_1", { id: "c_1", name: "Personal", projectIds: [], revision: "1" }],
      ["c_2", { id: "c_2", name: "Studio", projectIds: [], revision: "1" }],
    ]),
  };
  assert.deepEqual(
    scopeChoices(index).map((choice) => [choice.label, choice.route]),
    [
      ["All Workspaces", { name: "home" }],
      ["Personal", { name: "workspace", workspaceId: "c_1" }],
      ["Studio", { name: "workspace", workspaceId: "c_2" }],
    ],
  );
  assert.equal(scopeChoices().length, 1);
  assert.equal(scopeKeyOf({ kind: "all" }), "all");
  assert.equal(scopeKeyOf({ kind: "workspace", workspaceId: "c_2" }), "c_2");
});

void test("the quick navigation reaches top-level pages only", () => {
  assert.deepEqual(
    DESTINATIONS.map((destination) => destination.route.name),
    ["home", "attention", "sessions", "nodes"],
  );
  assert.ok(
    DESTINATIONS.every((destination) => TOP_LEVEL.has(destination.route.name)),
  );
  assert.equal(TOP_LEVEL.has("session"), false);
});

void test("a page says when the lists hold only part of the Node", () => {
  const index = emptyPortfolioIndex("local");
  assert.equal(
    coverageNotice({ index, runtimeCoverage: "complete" }),
    undefined,
  );
  assert.match(
    coverageNotice({
      index: { ...index, coverage: "truncated" },
      runtimeCoverage: "complete",
    }) ?? "",
    /^Showing part of this Node\./u,
  );
  assert.equal(
    coverageNotice({ index, runtimeCoverage: "partial" }),
    "Showing part of this Node: it has more than 64 running Sessions. Some Sessions or states may be missing.",
  );
  assert.equal(
    coverageNotice({
      index: {
        ...index,
        coverage: "truncated",
        cut: { kind: "workspaces", limit: 100 },
      },
      runtimeCoverage: "partial",
    }),
    "Showing part of this Node: it has more than 100 Workspaces. Some Sessions or states may be missing.",
  );
  assert.match(
    coverageNotice({
      index: {
        ...index,
        coverage: "truncated",
        cut: { kind: "sessions", limit: 4000 },
      },
      runtimeCoverage: "complete",
    }) ?? "",
    /more than 4,000 Sessions\./u,
  );
});

void test("pages name the one Node a filter shows", () => {
  const nodes = [
    { hostLabel: "This computer", nodeId: "local" },
    { hostLabel: "vps", nodeId: "remote:vps" },
  ];
  assert.equal(nodeFilterNotice("all", nodes), undefined);
  assert.match(nodeFilterNotice("remote:vps", nodes) ?? "", /^Showing vps\./u);
  assert.equal(nodeFilterNotice("local", nodes.slice(0, 1)), undefined);
});
