import assert from "node:assert/strict";
import test from "node:test";

import {
  CliArgumentError,
  type ParsedOptions,
} from "../../command-line/input/index.js";

import { readMethod, readPull } from "./merge.js";

const parsed = (
  positionals: readonly string[],
  options: readonly (readonly [string, string])[] = [],
): ParsedOptions => ({
  flags: new Set(),
  options: new Map(options),
  positionals,
});

const refusal = (message: string) => (error: unknown) =>
  error instanceof CliArgumentError && error.message === message;

const BOTH =
  "Name the pull request by its github.com address or by '--repository' and '--number', not both.";
const EITHER =
  "Name the pull request by its address or by '--repository' and '--number'.";

void test("a pull request is named by its address or by repository and number", () => {
  assert.deepEqual(
    readPull(parsed(["https://github.com/acme/widgets/pull/42"])),
    { number: 42, repository: "acme/widgets" },
  );
  assert.deepEqual(
    readPull(parsed(["https://github.com/acme/widgets/pull/42/"])),
    { number: 42, repository: "acme/widgets" },
  );
  assert.deepEqual(
    readPull(
      parsed(
        [],
        [
          ["--number", "7"],
          ["--repository", "acme/widgets"],
        ],
      ),
    ),
    { number: 7, repository: "acme/widgets" },
  );
});

void test("an address and its parts together, or neither, are refused", () => {
  assert.throws(
    () =>
      readPull(
        parsed(
          ["https://github.com/acme/widgets/pull/42"],
          [["--number", "42"]],
        ),
      ),
    refusal(BOTH),
  );
  assert.throws(
    () => readPull(parsed(["https://example.com/acme/widgets/pull/42"])),
    refusal(BOTH),
  );
  assert.throws(
    () => readPull(parsed([], [["--repository", "acme/widgets"]])),
    refusal(EITHER),
  );
  assert.throws(
    () => readPull(parsed([], [["--number", "7"]])),
    refusal(EITHER),
  );
});

void test("a number must be a positive integer and one address is all it takes", () => {
  const refusesNumber = (number: string) => {
    assert.throws(
      () =>
        readPull(
          parsed(
            [],
            [
              ["--number", number],
              ["--repository", "acme/widgets"],
            ],
          ),
        ),
      refusal("Option '--number' must be a positive integer."),
    );
  };
  refusesNumber("0");
  refusesNumber("-3");
  refusesNumber("1.5");
  refusesNumber("seven");
  assert.throws(
    () => readPull(parsed(["one", "two"])),
    refusal("The command takes no positional arguments."),
  );
});

void test("a merge method is squash, merge or rebase, or left to the Node", () => {
  assert.equal(
    readMethod(new Map<string, string>().get("--method")),
    undefined,
  );
  assert.deepEqual(["merge", "rebase", "squash"].map(readMethod), [
    "merge",
    "rebase",
    "squash",
  ]);
  assert.throws(
    () => readMethod("fast-forward"),
    refusal("Option '--method' must be squash, merge or rebase."),
  );
});
