import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliDependencies, CliIo } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";
import {
  absentNodeConnector,
  scriptedDependencies,
} from "../../testing/scripted-node.js";
import { leafExample } from "../index.js";

import { CLI_PROTOCOL_VERSION } from "./commands.js";
import { treeNodes } from "./tree.js";

const capture = () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  };
  return { io, stderr, stdout };
};

const cli = makeTestCli({} as CliDependencies);

void test("version prints the version alone, and JSON adds the protocol", async () => {
  assert.equal(CLI_PROTOCOL_VERSION, MAIA_PROTOCOL_VERSION);
  const text = capture();
  assert.equal(await cli(["--version"], "1.2.3", text.io), 0);
  assert.deepEqual(text.stdout, ["1.2.3\n"]);
  const json = capture();
  assert.equal(await cli(["version", "--json"], "1.2.3", json.io), 0);
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    ok: true,
    result: {
      command: "version",
      name: "maia",
      protocol: MAIA_PROTOCOL_VERSION,
      version: "1.2.3",
    },
  });
  const short = capture();
  assert.equal(await cli(["-v"], "1.2.3", short.io), 64);
  assert.match(short.stderr.join(""), /Unknown option '-v'/u);
});

void test("completion prints one shell's script, and refuses others and --json", async () => {
  const zsh = capture();
  assert.equal(await cli(["completion", "zsh"], "0.0.0", zsh.io), 0);
  assert.match(
    zsh.stdout.join(""),
    /bashcompinit[\s\S]*complete -F _maia maia/u,
  );
  const results = await Promise.all(
    [
      ["completion"],
      ["completion", "powershell"],
      ["completion", "bash", "extra"],
      ["--json", "completion", "bash"],
    ].map((argv) => cli(argv, "0.0.0", capture().io)),
  );
  assert.deepEqual(results, [64, 64, 64, 64]);
});

void test("Skill digest and its one-canary alias print the same digest and forward every token", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const handed: (readonly string[])[] = [];
      const digest = `sha256:${"a".repeat(64)}\n`;
      const digestCli = makeTestCli(
        scriptedDependencies(absentNodeConnector, {
          runAgent: (arguments_, io) =>
            Effect.sync(() => {
              handed.push(arguments_);
              io.stdout(digest);
              return 0;
            }),
        }),
      );
      yield* Effect.forEach(["skill", "extension"], (noun) =>
        Effect.gen(function* () {
          const output = capture();
          assert.equal(
            yield* Effect.promise(() =>
              digestCli(
                ["agent", noun, "digest", "./SKILL.md", "--extra"],
                "0.0.0",
                output.io,
              ),
            ),
            0,
          );
          assert.deepEqual(output.stdout, [digest]);
          assert.deepEqual(output.stderr, []);
        }),
      );
      assert.deepEqual(handed, [
        ["skill", "digest", "./SKILL.md", "--extra"],
        ["skill", "digest", "./SKILL.md", "--extra"],
      ]);
    }),
  ));

void test("every leaf the tree marks json: false refuses the global --json", async () => {
  const marked = treeNodes().filter((node) => node.json === false);
  assert.deepEqual(
    marked.map((node) => node.path.join(" ")),
    [
      "terminal shell-integration",
      "agent",
      "agent skill digest",
      "agent extension digest",
      "completion",
    ],
  );
  const outcomes = await Promise.all(
    marked.map(async (node) => {
      const output = capture();
      const [, ...argv] = (leafExample(node) ?? "").split(" ");
      const code = await cli(["--json", ...argv], "0.0.0", output.io);
      const failure = JSON.parse(output.stderr.join("")) as {
        readonly error: { readonly message: string };
      };
      return [code, failure.error.message, output.stdout];
    }),
  );
  assert.deepEqual(outcomes, [
    [
      64,
      "'maia terminal shell-integration' does not take the global '--json'; omit it.",
      [],
    ],
    [
      64,
      "'maia agent' does not take the global '--json'; use '--json-events' with print mode.",
      [],
    ],
    [
      64,
      "'maia agent skill digest' does not take the global '--json'; omit it.",
      [],
    ],
    [
      64,
      "'maia agent extension digest' does not take the global '--json'; omit it.",
      [],
    ],
    [64, "'maia completion' does not take the global '--json'; omit it.", []],
  ]);
});
