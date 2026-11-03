import assert from "node:assert/strict";
import test from "node:test";

import { isControlCharacter } from "@maiaos/sdk";

import { jsonLine } from "./json.js";

/** The first 196,608 code points, and the tag characters at U+E0000 that a model reads and a person does not. */
const POINTS = [
  ...Array.from({ length: 196_608 }, (_, point) => point),
  ...Array.from({ length: 4096 }, (_, offset) => 917_504 + offset),
];

void test("a JSON line escapes every control the protocol refuses in text, and decodes to the same value", () => {
  const unescaped = POINTS.filter((point) => point < 55_296 || point > 57_343)
    .map((point) => String.fromCodePoint(point))
    .filter((text) => {
      const line = jsonLine({ text });
      assert.equal(line.endsWith("}\n"), true);
      assert.equal((JSON.parse(line) as { text: string }).text, text);
      return isControlCharacter(text) && line.slice(0, -1).includes(text);
    });
  assert.deepEqual(unescaped, []);
});

void test("a JSON line leaves the text of a person alone", () => {
  const joiner = String.fromCodePoint(8205);
  const value = {
    joined: `a${joiner}b`,
    name: "Zoë 日本 😀",
    quote: 'say "hi"',
  };
  assert.equal(jsonLine(value), `${JSON.stringify(value)}\n`);
});
