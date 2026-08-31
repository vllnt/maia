import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

void test("the button atom owns compact and default control sizes", async () => {
  const source = await readFile(new URL("button.tsx", import.meta.url), "utf8");

  assert.match(source, /type ButtonSize = "compact" \| "default"/u);
  assert.match(source, /size = "default"/u);
  assert.match(source, /minHeight: "\$controlCompact"/u);
  assert.match(source, /minHeight: "\$controlDefault"/u);
  assert.match(source, /size === "compact" \? icon\.compact : icon\.default/u);
});
