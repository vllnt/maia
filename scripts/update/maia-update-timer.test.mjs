import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

/**
 * The directives of the `[Timer]` section, as a map from name to values.
 * @param {string} text
 * @returns {Map<string, string[]>}
 */
const timerDirectives = (text) => {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  const start = lines.indexOf("[Timer]") + 1;
  const rest = lines.slice(start);
  const end = rest.findIndex((line) => line.startsWith("["));
  const body = end === -1 ? rest : rest.slice(0, end);
  return body.reduce((directives, line) => {
    const [key = "", ...value] = line.split("=");
    return directives.set(key, [
      ...(directives.get(key) ?? []),
      value.join("="),
    ]);
  }, /** @type {Map<string, string[]>} */ (new Map()));
};

const unit = fileURLToPath(new URL("maia-update.timer", import.meta.url));
const timer = timerDirectives(await readFile(unit, "utf8"));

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
