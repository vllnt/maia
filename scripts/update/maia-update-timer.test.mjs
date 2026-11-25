import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { sectionDirectives } from "./unit-directives.mjs";

const unit = fileURLToPath(new URL("maia-update.timer", import.meta.url));
const timer = sectionDirectives(await readFile(unit, "utf8"), "[Timer]");

void test("ticks 15 minutes after the last tick finished, from 2 minutes after boot (D-288)", () => {
  assert.deepEqual(timer.get("OnBootSec"), ["2min"]);
  assert.deepEqual(timer.get("OnUnitInactiveSec"), ["15min"]);
});

void test("spreads each tick by at most 30 seconds", () => {
  assert.deepEqual(timer.get("RandomizedDelaySec"), ["30s"]);
});

void test("no longer ticks on the clock, which waited up to 17 minutes", () => {
  assert.equal(timer.has("OnCalendar"), false);
});
