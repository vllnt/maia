import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";

import { TREE_SECTIONS, treeNodes } from "../../command-tree/index.js";
import { type CliIo, makeCli } from "../../index.js";
import {
  absentNodeConnector,
  NO_REMOTE_NODES,
  scriptedDependencies,
} from "../../testing/scripted-node.js";

void test("offers create, list, show and cancel, each with --json, and routes a create by the Session it wakes", () => {
  const trigger = treeNodes().filter(({ path }) => path[0] === "trigger");
  assert.deepEqual(
    trigger.map(({ path }) => path.join(" ")),
    [
      "trigger",
      "trigger create",
      "trigger list",
      "trigger show",
      "trigger cancel",
    ],
  );
  assert.deepEqual(
    trigger.map(({ operations, route }) => [operations, route]),
    [
      [[], undefined],
      [["trigger.create"], "<session-id>"],
      [["trigger.list"], undefined],
      [["trigger.show"], undefined],
      [["trigger.cancel"], undefined],
    ],
  );
  assert.deepEqual(
    trigger.filter(({ json }) => json === false),
    [],
  );
});

void test("maia --help still lists every root command, trigger among them", async () => {
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: constVoid,
    stdin: () => Effect.succeed(""),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const cli = makeCli(
    scriptedDependencies(absentNodeConnector, NO_REMOTE_NODES),
  );
  assert.equal(await Effect.runPromise(cli(["--help"], "0.0.0", io)), 0);
  const listed = new Set(
    stdout
      .join("")
      .split("\n")
      .map((line) => /^ {2}(\S+)/u.exec(line)?.[1]),
  );
  const roots = TREE_SECTIONS.flatMap(([, names]) => names);
  assert.ok(roots.includes("trigger"));
  assert.deepEqual(
    roots.filter((name) => !listed.has(name)),
    [],
  );
});
