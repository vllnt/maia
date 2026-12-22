import assert from "node:assert/strict";
import test from "node:test";

import { terminalInputBytes } from "./keys.js";

const bytes = (text: string | undefined, keys?: string) =>
  terminalInputBytes([
    ...(text === undefined ? [] : [["--text", text] as const]),
    ...(keys === undefined ? [] : [["--keys", keys] as const]),
  ]).toString("utf8");

const inOrder = (...parts: readonly (readonly [string, string])[]) =>
  terminalInputBytes(parts).toString("utf8");

void test("sends the text, then the keys in order", () => {
  assert.equal(bytes("ls", "Enter"), "ls\r");
  assert.equal(bytes(undefined, "Escape Tab"), "\u001B\t");
});

void test("keeps the order the parts were given in", () => {
  assert.equal(inOrder(["--keys", "Enter"], ["--text", "abc"]), "\rabc");
  assert.equal(inOrder(["--text", "ls"], ["--keys", "Enter"]), "ls\r");
});

void test("maps named, control and alt keys", () => {
  assert.equal(bytes(undefined, "Up"), "\u001B[A");
  assert.equal(bytes(undefined, "C-c"), "\u0003");
  assert.equal(bytes(undefined, "C-z"), "\u001A");
  assert.equal(bytes(undefined, "M-b"), "\u001Bb");
  assert.equal(bytes(undefined, "M-,"), "\u001B,");
  assert.equal(bytes(undefined, "F5"), "\u001B[15~");
});

void test("treats key-looking text as literal text", () => {
  assert.equal(bytes("Enter"), "Enter");
});

void test("refuses unknown keys", () => {
  assert.throws(() => bytes(undefined, "enter"), /Unknown key 'enter'/u);
  assert.throws(() => bytes(undefined, "C-A"), /Unknown key/u);
  assert.throws(() => bytes(undefined, "C-["), /Unknown key/u);
});
