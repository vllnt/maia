import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

void test("the heading remains a styleable Tamagui text boundary", async () => {
  const source = await readFile(
    new URL("heading.tsx", import.meta.url),
    "utf8",
  );

  assert.match(source, /const maiaHeading = Text\.styleable<HeadingProps>/u);
  assert.match(source, /export \{ maiaHeading as Heading \}/u);
  assert.match(source, /componentName: "MaiaHeading"/u);
  assert.match(source, /isText: true/u);
  assert.match(source, /accessibilityRole="header"/u);
  assert.match(source, /aria-level=\{level\}/u);
  assert.match(source, /role="heading"/u);
});
