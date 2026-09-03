import assert from "node:assert/strict";
import test from "node:test";

import type { CliIo } from "../command-line/output.js";

import {
  isAgentInvocation,
  type MaiaBootstrapDependencies,
  runMaiaBootstrap,
} from "./run.js";

const createIo = () => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  };
  return { io, stderr, stdout };
};

const input = (arguments_: readonly string[], io: CliIo) => ({
  arguments_,
  currentNodeVersion: "24.19.0",
  expectedNodeVersion: "24.19.0",
  io,
  version: "0.0.0",
});

void test("recognizes only direct Agent invocations", () => {
  assert.equal(isAgentInvocation(["agent"]), true);
  assert.equal(isAgentInvocation(["--json", "agent"]), false);
  assert.equal(isAgentInvocation(["status"]), false);
});

void test("starts Agent without importing the product CLI", async () => {
  const capture = createIo();
  let productLoads = 0;
  const dependencies: MaiaBootstrapDependencies = {
    loadAgentHarness: () =>
      Promise.resolve({
        runMaiaAgent: (arguments_) => {
          assert.deepEqual(arguments_, ["-ne"]);
          return Promise.resolve(17);
        },
      }),
    loadProductCli: () => {
      productLoads += 1;
      return Promise.reject(new Error("broken product CLI"));
    },
  };

  assert.equal(
    await runMaiaBootstrap(input(["agent", "-ne"], capture.io), dependencies),
    17,
  );
  assert.equal(productLoads, 0);
});

void test("routes normal Agent invocations directly to the harness", async () => {
  const capture = createIo();
  let productLoads = 0;
  const dependencies: MaiaBootstrapDependencies = {
    loadAgentHarness: () =>
      Promise.resolve({
        runMaiaAgent: (arguments_) => {
          assert.deepEqual(arguments_, ["-e", "review.ts", "--plan"]);
          return Promise.resolve(19);
        },
      }),
    loadProductCli: () => {
      productLoads += 1;
      return Promise.resolve({});
    },
  };

  assert.equal(
    await runMaiaBootstrap(
      input(["agent", "-e", "review.ts", "--plan"], capture.io),
      dependencies,
    ),
    19,
  );
  assert.equal(productLoads, 0);
});

void test("runs recovery before enforcing the Node version", async () => {
  const capture = createIo();
  const dependencies: MaiaBootstrapDependencies = {
    loadAgentHarness: () =>
      Promise.resolve({ runMaiaAgent: () => Promise.resolve(0) }),
    loadProductCli: () => Promise.resolve({ runCli: () => Promise.resolve(0) }),
  };

  const recoveryInput = {
    ...input(["--json", "recovery"], capture.io),
    currentNodeVersion: "0.0.0",
  };
  assert.equal(await runMaiaBootstrap(recoveryInput, dependencies), 70);
  const output = JSON.parse(capture.stdout.join("")) as {
    readonly result: {
      readonly checks: readonly {
        readonly code: string;
        readonly ok: boolean;
      }[];
    };
  };
  assert.equal(
    output.result.checks.find(({ code }) => code === "node_runtime")?.ok,
    false,
  );
});

void test("routes ordinary commands through the product CLI", async () => {
  const capture = createIo();
  let agentLoads = 0;
  const dependencies: MaiaBootstrapDependencies = {
    loadAgentHarness: () => {
      agentLoads += 1;
      return Promise.resolve({});
    },
    loadProductCli: () =>
      Promise.resolve({
        runCli: (arguments_) => {
          assert.deepEqual(arguments_, ["status"]);
          return Promise.resolve(31);
        },
      }),
  };

  assert.equal(
    await runMaiaBootstrap(input(["status"], capture.io), dependencies),
    31,
  );
  assert.equal(agentLoads, 0);
});
