import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import type { CliIo } from "../command-line/index.js";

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
  currentNodeVersion: "24.22.1",
  expectedNodeVersion: "24.22.1",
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
    loadAgent: () =>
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
    await Effect.runPromise(
      runMaiaBootstrap(input(["agent", "-ne"], capture.io), dependencies),
    ),
    17,
  );
  assert.equal(productLoads, 0);
});

void test("routes normal Agent invocations directly to the agent", async () => {
  const capture = createIo();
  let productLoads = 0;
  const dependencies: MaiaBootstrapDependencies = {
    loadAgent: () =>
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
    await Effect.runPromise(
      runMaiaBootstrap(
        input(["agent", "-e", "review.ts", "--plan"], capture.io),
        dependencies,
      ),
    ),
    19,
  );
  assert.equal(productLoads, 0);
});

void test("routes a profile-prefixed Agent invocation to product validation", async () => {
  const capture = createIo();
  let agentLoads = 0;
  const dependencies: MaiaBootstrapDependencies = {
    loadAgent: () => {
      agentLoads += 1;
      return Promise.resolve({ runMaiaAgent: () => Promise.resolve(0) });
    },
    loadProductCli: () =>
      Promise.resolve({
        runCli: (arguments_) => {
          assert.deepEqual(arguments_, [
            "--profile",
            "runtime-a",
            "agent",
            "prompt",
          ]);
          return Effect.succeed(64);
        },
      }),
  };

  assert.equal(
    await Effect.runPromise(
      runMaiaBootstrap(
        input(["--profile", "runtime-a", "agent", "prompt"], capture.io),
        dependencies,
      ),
    ),
    64,
  );
  assert.equal(agentLoads, 0);
});

void test("runs recovery before enforcing the Node version", async () => {
  const capture = createIo();
  const dependencies: MaiaBootstrapDependencies = {
    loadAgent: () =>
      Promise.resolve({ runMaiaAgent: () => Promise.resolve(0) }),
    loadProductCli: () => Promise.resolve({ runCli: () => Effect.succeed(0) }),
  };

  const recoveryInput = {
    ...input(["--json", "doctor"], capture.io),
    currentNodeVersion: "0.0.0",
  };
  assert.equal(
    await Effect.runPromise(runMaiaBootstrap(recoveryInput, dependencies)),
    70,
  );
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
  assert.deepEqual(
    output.result.checks.map(({ code }) => code),
    ["bootstrap", "node_runtime", "cli_payload", "agent"],
  );
});

void test("routes ordinary commands through the product CLI", async () => {
  const capture = createIo();
  let agentLoads = 0;
  const dependencies: MaiaBootstrapDependencies = {
    loadAgent: () => {
      agentLoads += 1;
      return Promise.resolve({});
    },
    loadProductCli: () =>
      Promise.resolve({
        runCli: (arguments_) => {
          assert.deepEqual(arguments_, ["status"]);
          return Effect.succeed(31);
        },
      }),
  };

  assert.equal(
    await Effect.runPromise(
      runMaiaBootstrap(input(["status"], capture.io), dependencies),
    ),
    31,
  );
  assert.equal(agentLoads, 0);
});

void test("leaves recovery help to the product CLI", async () => {
  const capture = createIo();
  const forwarded: (readonly string[])[] = [];
  const dependencies: MaiaBootstrapDependencies = {
    loadAgent: () =>
      Promise.resolve({ runMaiaAgent: () => Promise.resolve(0) }),
    loadProductCli: () =>
      Promise.resolve({
        runCli: (arguments_: readonly string[]) =>
          Effect.sync(() => {
            forwarded.push(arguments_);
            return 0;
          }),
      }),
  };
  assert.equal(
    await Effect.runPromise(
      runMaiaBootstrap(input(["doctor", "--help"], capture.io), dependencies),
    ),
    0,
  );
  assert.deepEqual(forwarded, [["doctor", "--help"]]);
  assert.deepEqual(capture.stdout, []);
});

void test("reports an unsupported Node runtime in the error envelope under --json", async () => {
  let loads = 0;
  const dependencies: MaiaBootstrapDependencies = {
    loadAgent: () => {
      loads += 1;
      return Promise.resolve({});
    },
    loadProductCli: () => {
      loads += 1;
      return Promise.resolve({});
    },
  };
  const run = async (arguments_: readonly string[]) => {
    const capture = createIo();
    const exitCode = await Effect.runPromise(
      runMaiaBootstrap(
        { ...input(arguments_, capture.io), currentNodeVersion: "24.24.0" },
        dependencies,
      ),
    );
    return { exitCode, stderr: capture.stderr, stdout: capture.stdout };
  };
  const message = "Maia CLI requires Node 24.22.1; received 24.24.0.";

  const json = await Promise.all(
    [
      ["--json", "version"],
      ["version", "--json"],
      ["--profile", "scratch-test", "--json", "status"],
    ].map(run),
  );
  assert.deepEqual(
    json.map(({ exitCode, stderr, stdout }) => ({
      envelopes: stderr.map((line): unknown => JSON.parse(line)),
      exitCode,
      stdout,
    })),
    json.map(() => ({
      envelopes: [
        {
          error: { code: "runtime_unsupported", message, retryable: false },
          ok: false,
        },
      ],
      exitCode: 69,
      stdout: [],
    })),
  );
  const text = await Promise.all(
    [
      ["version"],
      ["session", "send", "s1", "--", "--json"],
      ["agent", "--json"],
    ].map(run),
  );
  assert.deepEqual(
    text,
    text.map(() => ({ exitCode: 69, stderr: [`${message}\n`], stdout: [] })),
  );
  assert.equal(loads, 0);
});
