import assert from "node:assert/strict";
import test from "node:test";

import { exampleFor, parseUsage } from "./grammar.js";
import { treeUsages } from "./tree.js";

void test("reads path words, positionals, options and their types", () => {
  assert.deepEqual(
    parseUsage(
      "session list (--project <project-id> | --all) [--state <state>[,<state>...]] [--limit <1..100>] [--after <cursor>]",
    ),
    {
      args: [
        {
          name: "--project",
          oneOf: 1,
          required: true,
          type: "id",
          value: "<project-id>",
        },
        { name: "--all", oneOf: 1, required: true },
        { name: "--state", type: "list", value: "<state>[,<state>...]" },
        {
          max: 100,
          min: 1,
          name: "--limit",
          type: "integer",
          value: "<1..100>",
        },
        { name: "--after", type: "cursor", value: "<cursor>" },
      ],
      path: ["session", "list"],
    },
  );
});

void test("reads choices, repeats, literal values and the -- separator", () => {
  assert.deepEqual(
    parseUsage("turn wait <turn-id>... [--any] [--timeout <1..86400 seconds>]")
      .args[0],
    { name: "<turn-id>", repeated: true, required: true, type: "id" },
  );
  assert.deepEqual(
    parseUsage("connection create --executor <codex-cli|claude-code>").args,
    [
      {
        choices: ["codex-cli", "claude-code"],
        name: "--executor",
        required: true,
        type: "choice",
        value: "<codex-cli|claude-code>",
      },
    ],
  );
  assert.deepEqual(
    parseUsage("run inbox check --coordinator-epoch 1 [--source claude,codex]")
      .args,
    [
      {
        choices: ["1"],
        name: "--coordinator-epoch",
        required: true,
        type: "choice",
        value: "1",
      },
      {
        choices: ["claude", "codex"],
        name: "--source",
        type: "list",
        value: "claude,codex",
      },
    ],
  );
  assert.deepEqual(
    parseUsage(
      "execution command run <instance-id> -- <absolute-executable> [arguments...]",
    ).args.map((argument) => argument.name),
    ["<instance-id>", "--", "<absolute-executable>", "arguments"],
  );
});

void test("parses every authored usage into a path and named arguments", () => {
  treeUsages().forEach((usage) => {
    const form = parseUsage(usage);
    assert.ok(form.path.length > 0, usage);
    assert.ok(
      form.args.every((argument) => argument.name.length > 0),
      usage,
    );
  });
});

void test("reads a short and long option as one, and composite values as text", () => {
  assert.deepEqual(
    parseUsage("agent [-e|--extension <path>] [-ne|--no-extensions] [prompt]")
      .args,
    [
      { name: "--extension", type: "path", value: "<path>" },
      { name: "--no-extensions" },
      { name: "prompt" },
    ],
  );
  assert.deepEqual(
    parseUsage(
      "session attach <session-id> [--after <epoch>:<sequence>] [--since <days>d]",
    ).args.slice(1),
    [
      { name: "--after", value: "<epoch>:<sequence>" },
      { name: "--since", value: "<days>d" },
    ],
  );
});

void test("builds an example from the path and the required arguments", () => {
  assert.equal(
    exampleFor(
      parseUsage(
        "session start <session-id> --expected-revision <revision> [--command-id <id>] [--wait]",
      ),
    ),
    "maia session start session_1 --expected-revision 1",
  );
  assert.equal(
    exampleFor(
      parseUsage(
        "session approval answer <approval-id> (--text <answer> | --option <option-id>) [--command-id <id>]",
      ),
    ),
    "maia session approval answer approval_1 --text 'text'",
  );
  assert.equal(
    exampleFor(parseUsage("connection create --executor <executor-id>")),
    "maia connection create --executor codex-cli",
  );
  assert.equal(
    exampleFor(parseUsage("hold place --input-stdin")),
    "maia hold place --input-stdin",
  );
});
