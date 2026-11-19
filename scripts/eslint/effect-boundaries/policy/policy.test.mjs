import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../source-organization/index.mjs";
import { effectCapabilities } from "../audit/index.mjs";

import {
  effectBoundariesPolicy,
  effectLink,
  isAllowedCapability,
} from "./policy.mjs";

/** GitHub's heading anchors for the headings of a Markdown file. @param {string} file */
const headingAnchors = (file) =>
  new Set(
    readFileSync(resolve(repositoryRoot, file), "utf8")
      .split("\n")
      .filter((line) => line.startsWith("## "))
      .map((line) =>
        line
          .slice(3)
          .toLowerCase()
          .replaceAll(/[^a-z0-9 -]/gu, "")
          .replaceAll(" ", "-"),
      ),
  );

void test("every anchor is a heading of the policy document", () => {
  const anchors = headingAnchors(effectBoundariesPolicy.document);
  Object.values(effectBoundariesPolicy.anchors).forEach((anchor) => {
    assert.ok(anchors.has(anchor), anchor);
  });
  assert.equal(effectLink("baseline"), "docs/contributing/effect.mdx#baseline");
});

void test("each adapter names exact files, known capabilities and a reason", () => {
  const seen = new Set();
  effectBoundariesPolicy.boundaryAdapters.forEach(
    ({ adapter, allows, files, reason }) => {
      assert.ok(adapter.length > 0 && reason.length > 0, adapter);
      assert.ok(allows.length > 0 && files.length > 0, adapter);
      allows.forEach((capability) => {
        assert.ok(effectCapabilities.has(capability), capability);
      });
      files.forEach((file) => {
        assert.match(
          file,
          /^(?:apps|packages|services)\/[^/]+\/src\/.+\.[cm]?[jt]sx?$/u,
        );
        allows.forEach((capability) => {
          const key = `${file} ${capability}`;
          assert.equal(seen.has(key), false, `${key} is listed twice`);
          seen.add(key);
        });
      });
    },
  );
});

void test("an allowance matches one exact file and capability", () => {
  const facade = "packages/sdk/src/voice/orchestrator.ts";
  assert.equal(
    isAllowedCapability(facade, "promise-orchestration/await"),
    true,
  );
  assert.equal(
    isAllowedCapability(facade, "promise-orchestration/newPromise"),
    false,
  );
  assert.equal(
    isAllowedCapability(`${facade}x`, "promise-orchestration/await"),
    false,
  );
  assert.equal(
    isAllowedCapability(
      "packages/sdk/src/voice",
      "promise-orchestration/await",
    ),
    false,
  );
});
