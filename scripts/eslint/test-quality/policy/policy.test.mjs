import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../source-organization/index.mjs";

import { testLink, testQualityPolicy } from "./policy.mjs";

void test("every anchor is a heading of the testing policy", () => {
  const headings = new Set(
    readFileSync(resolve(repositoryRoot, testQualityPolicy.document), "utf8")
      .split("\n")
      .filter((line) => line.startsWith("## "))
      .map((line) => line.slice(3).toLowerCase().replaceAll(" ", "-")),
  );
  Object.values(testQualityPolicy.anchors).forEach((anchor) => {
    assert.ok(headings.has(anchor), anchor);
  });
  assert.equal(testLink("time"), "docs/contributing/testing.mdx#time");
});

void test("hang guards are named for what they guard", () => {
  ["withDeadline", "hangGuard", "deadline", "READY_GUARD"].forEach((name) => {
    assert.match(name, testQualityPolicy.hangGuardName);
  });
  ["timer", "sleep", "wait", "timeout"].forEach((name) => {
    assert.doesNotMatch(name, testQualityPolicy.hangGuardName);
  });
});

void test("each listed facility type gives a reason", () => {
  Object.values(testQualityPolicy.facilityTypes).forEach((reason) => {
    assert.ok(reason.length > 20, reason);
  });
});
