import assert from "node:assert/strict";
import test from "node:test";

import {
  applicationFile,
  messagesOf,
  reportsOf,
  testFile,
} from "../testing/fixture.mjs";

import { safeEqual } from "./safe-equal.mjs";

void test("accepts the shared helper", () => {
  const text = `import { safeEqual } from "../safe-equal/index.js";
export const matches = (proof: string, expected: string) => safeEqual(proof, expected);
`;
  assert.deepEqual(reportsOf(safeEqual, applicationFile(), text), []);
});

void test("rejects every way to reach the raw compare", () => {
  // The planted mistake: a raw compare that throws on unequal lengths.
  const text = `import { timingSafeEqual } from "node:crypto";
import { timingSafeEqual as same } from "crypto";
import crypto from "node:crypto";
export const a = (x: Buffer, y: Buffer) => crypto.timingSafeEqual(x, y);
export const b = (x: Buffer, y: Buffer) => crypto["timingSafeEqual"](x, y);
`;
  assert.deepEqual(reportsOf(safeEqual, applicationFile(), text), [
    "rawTimingSafeEqual@1",
    "rawTimingSafeEqual@2",
    "rawTimingSafeEqual@4",
    "rawTimingSafeEqual@5",
  ]);
});

void test("exempts only the helper itself", () => {
  const text = `import { timingSafeEqual } from "node:crypto";\n`;
  assert.deepEqual(
    reportsOf(safeEqual, "services/node/src/safe-equal/safe-equal.ts", text),
    [],
  );
  assert.deepEqual(
    reportsOf(safeEqual, "services/node/src/safe-equal/other.ts", text),
    ["rawTimingSafeEqual@1"],
  );
});

void test("leaves test files to their own rules", () => {
  assert.deepEqual(
    reportsOf(
      safeEqual,
      testFile(),
      'import { timingSafeEqual } from "node:crypto";\n',
    ),
    [],
  );
});

void test("names the helper and links the safe-equal section", () => {
  const [message] = messagesOf(
    safeEqual,
    applicationFile(),
    'import { timingSafeEqual } from "node:crypto";\n',
  );
  assert.match(message ?? "", /safeEqual from safe-equal/u);
  assert.match(message ?? "", /docs\/contributing\/effect\.mdx#safe-equal/u);
});
