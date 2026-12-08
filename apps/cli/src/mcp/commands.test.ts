import assert from "node:assert/strict";
import test from "node:test";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as Effect from "effect/Effect";

import type { CliDependencyResolver, CliIo } from "../index.js";
import { makeTestCli } from "../testing/cli.js";
import {
  absentNodeConnector,
  scriptedDependencies,
} from "../testing/scripted-node.js";

import type { ToolFleet } from "./server.js";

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

void test("maia mcp --worker hands the server the Session credential file and origin together, and only with --worker (G1)", async () => {
  const files: unknown[] = [];
  const serving = scriptedDependencies(absentNodeConnector, {
    serveMcp: (_version, worker, fleet) =>
      Effect.sync(() => {
        files.push({ fleet, worker });
        return 0;
      }),
  });
  const output: string[] = [];
  const io: CliIo = {
    stderr: (text) => output.push(text),
    stdout: (text) => output.push(text),
  };
  const run = (argv: readonly string[]) =>
    makeTestCli(serving)(argv, "1.2.3", io);
  const file = "/state/session-credentials/session_01/credential";
  const origin = "http://127.0.0.1:41999";
  const served = await run([
    "mcp",
    "--worker",
    "--credential-file",
    file,
    "--origin",
    origin,
  ]);
  assert.equal(served, 0);
  assert.deepEqual(files, [
    { fleet: undefined, worker: { origin, path: file } },
  ]);
  const refused = await Promise.all(
    [
      ["mcp", "--credential-file", file, "--origin", origin],
      ["mcp", "--worker", "--credential-file", file],
      ["mcp", "--worker", "--origin", origin],
    ].map(run),
  );
  assert.deepEqual(refused, [64, 64, 64]);
  assert.equal(files.length, 1);
  assert.ok(!output.join("").includes(file));
});

/** A CLI whose Nodes record each binding and coordinator tool call, and whose server keeps the fleet it got. */
const fleetCli = () => {
  const bound: string[] = [];
  const called: string[] = [];
  const fleets: (ToolFleet | undefined)[] = [];
  const resolver: CliDependencyResolver = (profile, remote) => {
    const name = remote?.name ?? "local";
    if (remote !== undefined) bound.push(name);
    return {
      ...scriptedDependencies(absentNodeConnector)(profile, remote),
      callCoordinatorTool: (operation) =>
        Effect.sync(() => {
          called.push(`${name} ${operation}`);
          return { ok: true, value: {} };
        }),
      serveMcp: (_version, _worker, fleet) =>
        Effect.sync(() => {
          fleets.push(fleet);
          return 0;
        }),
    };
  };
  const output: string[] = [];
  const io: CliIo = {
    stderr: (text) => output.push(text),
    stdout: (text) => output.push(text),
  };
  return {
    bound,
    called,
    fleets,
    run: (argv: readonly string[]) => makeTestCli(resolver)(argv, "1.2.3", io),
  };
};

void test("maia mcp gives the coordinator server each registered Node, bound once for the session; a worker's server gets none", async () => {
  const cli = fleetCli();
  await cli.run(["mcp"]);
  await cli.run(["mcp", "--worker"]);
  await cli.run(["--node", "beta", "mcp"]);
  const [coordinator, worker, named] = cli.fleets;
  assert.deepEqual(
    [
      coordinator?.node,
      coordinator?.chosen,
      worker,
      named?.node,
      named?.chosen,
    ],
    ["local", false, undefined, "beta", true],
  );
  const alpha = coordinator?.bind?.("alpha");
  assert.ok(alpha !== undefined);
  assert.equal(coordinator?.bind?.("alpha"), alpha);
  await Effect.runPromise(
    Effect.all([alpha("session.show", {}), alpha("session.show", {})]).pipe(
      Effect.provide(NodeCrypto.layer),
    ),
  );
  assert.deepEqual(cli.bound, ["beta", "alpha"]);
  assert.deepEqual(cli.called, ["alpha session.show", "alpha session.show"]);
});
