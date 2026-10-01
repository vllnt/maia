import assert from "node:assert/strict";
import test from "node:test";

import { checkFile, put, withFixture } from "../testing/fixture.mjs";

import { folderCase, toKebabCase } from "./folder-case.mjs";

void test("accepts kebab-case folders, route segments and generic folders left to layout", () =>
  withFixture((root) => {
    [
      "packages/example/src/managed-turn/v2-reader/reader.ts",
      "apps/site/app/llms.txt/route.ts",
      "apps/site/app/docs/[slug]/page.tsx",
      "apps/client/src/app/(tabs)/[[...rest]]/index.tsx",
      "apps/site/app/docs/[slug-name]/[page_id]/page.tsx",
      "apps/site/app/@modal/(.)photo/(..)(..)share/page.tsx",
      "apps/site/app/_components/hero/page.tsx",
      "packages/example/src/__tests__/value.test.ts",
    ].forEach((file) => {
      put(root, file);
      assert.deepEqual(checkFile(folderCase, { file, root }), [], file);
    });
  }));

void test("reports every non-kebab folder with a kebab-case suggestion", () =>
  withFixture((root) => {
    const file = "packages/example/src/managedTurn/Voice_Capture/reader.ts";
    put(root, file);
    assert.deepEqual(
      checkFile(folderCase, { file, root }).map(({ key, messages }) => ({
        key,
        messages,
      })),
      [
        {
          key: "packages/example/src/managedTurn",
          messages: [
            "Rename folder packages/example/src/managedTurn to kebab-case, for example managed-turn/ (docs/source-organization.md#naming).",
          ],
        },
        {
          key: "packages/example/src/managedTurn/Voice_Capture",
          messages: [
            "Rename folder packages/example/src/managedTurn/Voice_Capture to kebab-case, for example voice-capture/ (docs/source-organization.md#naming).",
          ],
        },
      ],
    );
  }));

void test("route syntax is admitted only inside framework route trees", () =>
  withFixture((root) => {
    [
      "packages/example/src/[slug]/reader.ts",
      "apps/client/src/features/(group)/reader.ts",
      "apps/site/components/docs.v2/reader.ts",
    ].forEach((file) => {
      put(root, file);
      assert.equal(checkFile(folderCase, { file, root }).length, 1, file);
    });
    assert.equal(toKebabCase("HTTPServer"), "httpserver");
    assert.equal(toKebabCase("_private"), "private");
  }));
