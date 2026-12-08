import assert from "node:assert/strict";
import test from "node:test";

import { argumentLimitBreach, tokenizeArguments } from "./arguments.js";

void test("tokens get their roles up to --, with inline and separate option values", () => {
  assert.deepEqual(
    tokenizeArguments(
      [
        "a",
        "--project",
        "-odd",
        "--session=s",
        "--all",
        "b",
        "--",
        "--session",
        "c",
      ],
      new Set(["--project", "--session"]),
    ),
    [
      { index: 0, kind: "positional" },
      { index: 2, inline: false, kind: "value", name: "--project" },
      { index: 3, inline: true, kind: "value", name: "--session" },
      { index: 4, kind: "flag", name: "--all" },
      { index: 5, kind: "positional" },
    ],
  );
});

void test("an inline value of a flag stays one flag token", () => {
  assert.deepEqual(tokenizeArguments(["--all=yes"], new Set()), [
    { index: 0, kind: "flag", name: "--all=yes" },
  ]);
});

void test("names the first limit a command line breaks, counting bytes", () => {
  const word = "x".repeat(4096);
  assert.equal(
    argumentLimitBreach(Array.from({ length: 32 }, () => "a")),
    undefined,
  );
  assert.equal(argumentLimitBreach([word, word, word, word]), undefined);
  assert.equal(
    argumentLimitBreach(Array.from({ length: 33 }, () => "a"))?.message,
    "Too many arguments: 33 given, the limit is 32.",
  );
  assert.equal(
    argumentLimitBreach(["a", `${word}x`])?.message,
    "Argument 2 is too long: 4097 bytes, the limit for one argument is 4096 bytes.",
  );
  assert.equal(
    argumentLimitBreach(["é".repeat(2049)])?.message,
    "Argument 1 is too long: 4098 bytes, the limit for one argument is 4096 bytes.",
  );
  assert.equal(
    argumentLimitBreach([word, word, word, word, "a"])?.message,
    "The arguments are too long together: 16385 bytes, the limit is 16384 bytes (16 KiB).",
  );
});
