import assert from "node:assert/strict";
import test from "node:test";

import { checkFile, put, withFixture } from "../testing/fixture.mjs";

import { maxDepth } from "./max-depth.mjs";

void test("five folder levels below the source root pass", () =>
  withFixture((root) => {
    [
      "packages/example/src/a/b/c/d/e/value.ts",
      "apps/client/src/app/docs/a/b/c/index.tsx",
    ].forEach((file) => {
      put(root, file);
      assert.deepEqual(checkFile(maxDepth, { file, root }), [], file);
    });
  }));

void test("a sixth level is keyed by the first folder past the limit", () =>
  withFixture((root) => {
    ["f/value.ts", "f/g/value.test.ts"].forEach((tail) => {
      const file = `packages/example/src/a/b/c/d/e/${tail}`;
      put(root, file);
      assert.deepEqual(checkFile(maxDepth, { file, root }), [
        {
          count: 1,
          key: "packages/example/src/a/b/c/d/e/f",
          messages: [
            "packages/example/src/a/b/c/d/e/f is nested deeper than 5 folder levels below the source root; merge or lift its scopes (docs/contributing/source-organization.mdx#sub-scopes).",
          ],
          suppressible: true,
        },
      ]);
    });
  }));
