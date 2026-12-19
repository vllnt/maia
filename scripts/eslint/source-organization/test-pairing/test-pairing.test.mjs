import assert from "node:assert/strict";
import test from "node:test";

import { checkFile, putAll, withFixture } from "../testing/fixture.mjs";

import { testPairing } from "./test-pairing.mjs";

const folder = "packages/example/src/orders";

void test("tests pair with a sibling of the same stem or name their scope", () =>
  withFixture((root) => {
    putAll(root, [
      `${folder}/reader.ts`,
      `${folder}/view.tsx`,
      `${folder}/capture.web.ts`,
      `${folder}/testing/fixture.ts`,
      "packages/example/src/index.ts",
    ]);
    const tests = [
      `${folder}/reader.test.ts`,
      `${folder}/reader.integration.test.ts`,
      `${folder}/view.test.tsx`,
      `${folder}/view.spec.ts`,
      `${folder}/capture.test.ts`,
      `${folder}/capture.web.test.ts`,
      `${folder}/orders.test.ts`,
      `${folder}/index.test.ts`,
      `${folder}/testing/fixture.test.ts`,
      "packages/example/src/index.test.ts",
    ];
    putAll(root, tests);
    tests.forEach((file) => {
      assert.deepEqual(checkFile(testPairing, { file, root }), [], file);
    });
  }));

void test("a test without its implementation names the missing sibling and the scope test", () =>
  withFixture((root) => {
    const file = `${folder}/reader-failures.test.ts`;
    putAll(root, [`${folder}/reader.ts`, `${folder}/types.d.ts`, file]);
    assert.deepEqual(checkFile(testPairing, { file, root }), [
      {
        count: 1,
        key: file,
        messages: [
          `${file} has no sibling reader-failures.ts to verify; name it after the file it verifies or merge it into the scope-wide orders.test.ts (docs/contributing/source-organization.mdx#tests-and-fixtures).`,
        ],
        suppressible: true,
      },
    ]);
    const declaration = `${folder}/types.test.ts`;
    putAll(root, [declaration]);
    assert.equal(checkFile(testPairing, { file: declaration, root }).length, 1);
  }));

void test("an extension's tests verify the JSON beside them, which the lint policy pairs", () =>
  withFixture((root) => {
    const tests = [
      "extensions/maia/board/extension.test.ts",
      "extensions/maia/board/views/board.test.ts",
    ];
    putAll(root, tests);
    tests.forEach((file) => {
      assert.deepEqual(checkFile(testPairing, { file, root }), [], file);
    });
  }));
