import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { basename, dirname } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import extension from "./extension.json" with { type: "json" };

const folder = dirname(fileURLToPath(import.meta.url));

void test("the Board extension is named after its publisher and folder", () => {
  assert.equal(extension.id, `maia.${basename(folder)}`);
});

void test("the Board extension declares each view its views folder holds, and nothing else", () => {
  const held = readdirSync(`${folder}/views`)
    .filter((file) => !file.endsWith(".test.ts"))
    .map((file) => `views/${file}`);
  assert.deepEqual(extension.views, held);
});
