import assert from "node:assert/strict";
import test from "node:test";

import { tokenizeArguments } from "./arguments.js";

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
