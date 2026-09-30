import assert from "node:assert/strict";
import test from "node:test";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";

const runCli = async (argv: readonly string[]) => {
  const served: string[] = [];
  const profiles: (string | undefined)[] = [];
  const output: string[] = [];
  const io: CliIo = {
    stderr: (text) => output.push(text),
    stdout: (text) => output.push(text),
  };
  const code = await makeCli((profile): CliDependencies => {
    profiles.push(profile);
    return {
      serveMcp: (version: string) => {
        served.push(version);
        return Promise.resolve(0);
      },
    } as unknown as CliDependencies;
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
