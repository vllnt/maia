import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import type { CliIo } from "../index.js";
import { makeTestCli } from "../testing/cli.js";
import {
  absentNodeConnector,
  scriptedDependencies,
} from "../testing/scripted-node.js";

const runCli = async (argv: readonly string[]) => {
  const served: string[] = [];
  const profiles: (string | undefined)[] = [];
  const output: string[] = [];
  const io: CliIo = {
    stderr: (text) => output.push(text),
    stdout: (text) => output.push(text),
  };
  const serving = scriptedDependencies(absentNodeConnector, {
    serveMcp: (version) =>
      Effect.sync(() => {
        served.push(version);
        return 0;
      }),
  });
  const code = await makeTestCli((profile) => {
    profiles.push(profile);
    return serving(profile);
  })(argv, "1.2.3", io);
  return { code, output: output.join(""), profiles, served };
};

void test("maia mcp serves with the CLI version on the chosen profile", async () => {
  const plain = await runCli(["mcp"]);
  const profiled = await runCli(["--profile", "swarm-dogfood", "mcp"]);
  assert.deepEqual(
    [plain.code, plain.served, plain.output],
    [0, ["1.2.3"], ""],
  );
  assert.deepEqual(profiled.profiles, ["swarm-dogfood"]);
  assert.deepEqual(profiled.served, ["1.2.3"]);
});

void test("maia mcp takes no arguments and serves nothing on a bad call", async () => {
  const extra = await runCli(["mcp", "tools"]);
  assert.equal(extra.code, 64);
  assert.deepEqual(extra.served, []);
  assert.match(extra.output, /argument/iu);
});

void test("maia mcp accepts the fail-closed worker surface", async () => {
  const worker = await runCli(["mcp", "--worker"]);
  assert.equal(worker.code, 0);
  assert.deepEqual(worker.served, ["1.2.3"]);
});
