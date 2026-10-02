import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

void test("the input field draws every color from the active theme", async () => {
  const source = await readFile(
    new URL("input-field.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /borderColor: getVariable\(theme\.input\)/u);
  assert.match(source, /color: getVariable\(theme\.foreground\)/u);
  assert.match(
    source,
    /placeholderTextColor=\{getVariable\(theme\.mutedForeground\)\}/u,
  );
  assert.match(source, /<TextField/u);
});
