import assert from "node:assert/strict";
import test from "node:test";

import { NO_MODES, observe, resetBytes } from "./modes.js";

const ALTERNATE_SCREEN_ON = "\u001B[?1049h";
const ALTERNATE_SCREEN_OFF = "\u001B[?1049l";
const AUTOWRAP_OFF = "\u001B[?7l";
const AUTOWRAP_ON = "\u001B[?7h";
const CURSOR_HIDDEN = "\u001B[?25l";
const CURSOR_SHOWN = "\u001B[?25h";
const PASTE_ON = "\u001B[?2004h";
const PASTE_OFF = "\u001B[?2004l";
const KEYBOARD_ON = "\u001B[>7u\u001B[?u\u001B[c";
const KEYBOARD_OFF = "\u001B[<u";

const ENTER = `${ALTERNATE_SCREEN_ON}${AUTOWRAP_OFF}\u001B[2J\u001B[H${CURSOR_HIDDEN}${PASTE_ON}${KEYBOARD_ON}`;

void test("resets every mode that is on, latest first", () => {
  assert.equal(
    resetBytes(observe(NO_MODES, ENTER)),
    `${KEYBOARD_OFF}${PASTE_OFF}${CURSOR_SHOWN}${AUTOWRAP_ON}${ALTERNATE_SCREEN_OFF}`,
  );
});

void test("resets nothing for a mode that something already reset", () => {
  const entered = observe(NO_MODES, ENTER);
  const partly = observe(entered, `${KEYBOARD_OFF}${PASTE_OFF}`);
  assert.equal(
    resetBytes(partly),
    `${CURSOR_SHOWN}${AUTOWRAP_ON}${ALTERNATE_SCREEN_OFF}`,
  );
  const all = observe(
    partly,
    `${CURSOR_SHOWN}${AUTOWRAP_ON}${ALTERNATE_SCREEN_OFF}`,
  );
  assert.equal(resetBytes(all), "");
});

void test("follows the modify-other-keys fallback and ignores other sequences", () => {
  const fallback = observe(NO_MODES, "\u001B[>4;2m");
  assert.equal(resetBytes(fallback), "\u001B[>4;0m");
  const unrelated = observe(
    NO_MODES,
    "\u001B[31mred\u001B[0m\u001B[2K\u001B[3;4H\u001B[?2031h\u001B[?2031l",
  );
  assert.equal(resetBytes(unrelated), "");
});

void test("lets the last sequence of a mode win within one chunk", () => {
  assert.equal(
    resetBytes(observe(NO_MODES, `${CURSOR_SHOWN}${CURSOR_HIDDEN}`)),
    CURSOR_SHOWN,
  );
  assert.equal(
    resetBytes(observe(NO_MODES, `${CURSOR_HIDDEN}${CURSOR_SHOWN}`)),
    "",
  );
});
