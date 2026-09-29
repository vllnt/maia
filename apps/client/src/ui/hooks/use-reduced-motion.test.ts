import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// The hook imports React Native, so the Node runner checks its lifecycle contract in source.
const readHook = () =>
  readFile(new URL("use-reduced-motion.ts", import.meta.url), "utf8");

void test("reduced motion starts disabled and follows the host preference", async () => {
  const source = await readHook();

  assert.match(source, /useState\(false\)/u);
  assert.match(source, /AccessibilityInfo\.isReduceMotionEnabled\(\)/u);
  assert.match(
    source,
    /AccessibilityInfo\.addEventListener\(\s*"reduceMotionChanged",\s*setReducedMotion,?\s*\)/u,
  );
  assert.match(source, /return reducedMotion;/u);
});

void test("reduced motion subscribes once and releases the subscription on unmount", async () => {
  const source = await readHook();
  const cleanup = /return \(\) => \{(?<body>[^}]*)\};\s*\}, \[\]\);/u.exec(
    source,
  )?.groups?.body;

  assert.ok(cleanup, "the effect has an empty dependency list and a cleanup");
  assert.match(cleanup, /subscription\.remove\(\);/u);
  assert.match(cleanup, /mounted = false;/u);
  assert.match(source, /if \(mounted\) setReducedMotion\(enabled\);/u);
});
