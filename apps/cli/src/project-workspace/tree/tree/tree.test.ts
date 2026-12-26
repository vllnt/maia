import assert from "node:assert/strict";
import test from "node:test";

import { PROJECT_TREE } from "../index.js";

import { WORKSPACE_CONTAINER_LEAVES } from "./index.js";

void test("ends the project tree with the workspace and container leaves", () => {
  const slice = WORKSPACE_CONTAINER_LEAVES;
  assert.ok(slice.length > 0);
  assert.deepEqual(PROJECT_TREE.leaves.slice(-slice.length), slice);
});

const commandWords = (usage: string): readonly string[] => {
  const words = usage.split(" ");
  const end = words.findIndex((word) => !/^[a-z][a-z-]*$/u.test(word));
  return end === -1 ? words : words.slice(0, end);
};

const pascal = (word: string): string =>
  word
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

void test("each workspace and container leaf runs the command its usage names", () => {
  assert.deepEqual(
    WORKSPACE_CONTAINER_LEAVES.map((leaf) => leaf[4]?.run[1]),
    WORKSPACE_CONTAINER_LEAVES.map(
      (leaf) => `run${commandWords(leaf[0]).map(pascal).join("")}`,
    ),
  );
});
