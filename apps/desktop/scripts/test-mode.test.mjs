import assert from "node:assert/strict";
import test from "node:test";

import {
  desktopRendererTestArguments,
  parseDesktopTestArguments,
} from "./test-mode.mjs";

void test("defaults Desktop renderer tests to headless mode", () => {
  assert.deepEqual(parseDesktopTestArguments([]), { headed: false });
  assert.deepEqual(desktopRendererTestArguments(false), [
    "--filter",
    "@maiaos/web",
    "exec",
    "playwright",
    "test",
    "--config",
    "config/playwright.export.config.ts",
    "--workers=1",
  ]);
});

void test("requires an explicit single flag for headed mode", () => {
  assert.deepEqual(parseDesktopTestArguments(["--headed"]), { headed: true });
  assert.deepEqual(desktopRendererTestArguments(true).at(-1), "--headed");
  assert.throws(
    () => parseDesktopTestArguments(["--headless"]),
    /only the optional --headed/u,
  );
  assert.throws(
    () => parseDesktopTestArguments(["--headed", "--headed"]),
    /at most once/u,
  );
});
