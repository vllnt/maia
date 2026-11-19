import assert from "node:assert/strict";
import test from "node:test";

import { checkFile, put, withFixture } from "../testing/fixture.mjs";

import { genericFile } from "./generic-file.mjs";

void test("accepts files named after a responsibility", () =>
  withFixture((root) => {
    [
      "packages/example/src/orders/order-types.ts",
      "packages/example/src/orders/policy.ts",
      "packages/example/src/orders/shared-ledger.ts",
    ].forEach((file) => {
      put(root, file);
      assert.deepEqual(checkFile(genericFile, { file, root }), [], file);
    });
  }));

void test("rejects generic basenames in every form and case", () =>
  withFixture((root) => {
    [
      "packages/example/src/orders/types.ts",
      "packages/example/src/orders/Utils.tsx",
      "packages/example/src/orders/helpers.test.ts",
      "packages/example/src/orders/constants.web.ts",
      "packages/example/src/orders/misc.d.ts",
      "packages/example/src/orders/testing/shared.ts",
      "packages/example/src/orders/common.mjs",
    ].forEach((file) => {
      put(root, file);
      const [violation, ...rest] = checkFile(genericFile, { file, root });
      assert.equal(rest.length, 0, file);
      assert.equal(violation?.key, file, file);
      assert.match(
        violation.messages[0] ?? "",
        /^Rename .+ after the responsibility it owns .+\(docs\/contributing\/source-organization\.mdx#naming\)\.$/u,
      );
    });
  }));
