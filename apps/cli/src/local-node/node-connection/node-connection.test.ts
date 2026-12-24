import assert from "node:assert/strict";
import test from "node:test";

import type { NodeApiEffectDiscoveryOptions } from "@maiaos/sdk/node/effect";
import * as Effect from "effect/Effect";

import type { CliIo } from "../../index.js";
import { makeCli } from "../../index.js";
import { runtimeRootHome, testEnvironment } from "../../testing/cli.js";
import { NODE_STATUS } from "../../testing/node-status.js";
import {
  answeringTransport,
  scriptedConnection,
  scriptedDependencies,
} from "../../testing/scripted-node.js";
import {
  sessionCredential,
  startSessionNode,
} from "../../testing/session-node.js";

/** The CLI under an environment of `variables` and nothing ambient, with a connector that records operator discovery. */
const sessionCli = (variables: readonly (readonly [string, string])[]) => {
  const discoveries: NodeApiEffectDiscoveryOptions[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const cli = makeCli(
    scriptedDependencies((options) =>
      Effect.sync(() => {
        discoveries.push(options);
        return scriptedConnection(answeringTransport(NODE_STATUS));
      }),
    ),
  );
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdout: (text) => {
      stdout.push(text);
    },
  };
  return {
    discoveries,
    run: (argv: readonly string[]) =>
      Effect.runPromise(
        cli(argv, "0.0.0", io).pipe(Effect.provide(testEnvironment(variables))),
      ),
    stderr,
    stdout,
  };
};

const errorCodes = (lines: readonly string[]) =>
  lines.map(
    (line) =>
      (JSON.parse(line) as { readonly error: { readonly code: string } }).error
        .code,
  );

void test("a Session launch credential reaches the Node as that Session, never as the operator", async () => {
  const node = await startSessionNode(() => ({
    error: {
      code: "role_denied",
      message:
        "The worker role of this Session credential does not allow project.show.",
      retryable: false,
    },
    ok: false,
  }));
  const credential = sessionCredential();
  try {
    const cli = sessionCli([
      ["MAIA_SESSION_CREDENTIAL", credential],
      ["MAIA_NODE_ORIGIN", node.origin],
    ]);
    assert.equal(await cli.run(["--json", "status"]), 0);
    assert.equal(
      // A full ID needs no lookup, which a Session credential could not make.
      await cli.run(["--json", "project", "show", `project_${"a".repeat(32)}`]),
      77,
    );
    assert.deepEqual(errorCodes(cli.stderr), ["role_denied"]);
    assert.deepEqual(
      node.requests.map((request) => request.method),
      ["node.status", "node.status", "node.status", "project.show"],
    );
    node.requests.forEach((request) => {
      assert.equal(request.authorization, `Maia-Session ${credential}`);
    });
    assert.deepEqual(cli.discoveries, []);
  } finally {
    await node.close();
  }
});

void test("a Session credential without a valid Node origin fails closed before any discovery", async () => {
  const node = await startSessionNode(() => ({ ok: true, result: {} }));
  try {
    const origins = [
      undefined,
      "http://localhost:4100",
      node.origin.replace("127.0.0.1", "0.0.0.0"),
    ];
    const outcomes = await Promise.all(
      origins.map(async (origin) => {
        const cli = sessionCli([
          ["MAIA_SESSION_CREDENTIAL", sessionCredential()],
          ...(origin === undefined
            ? []
            : [["MAIA_NODE_ORIGIN", origin] as const]),
        ]);
        const code = await cli.run(["--json", "project", "show", "project_01"]);
        return [code, errorCodes(cli.stderr), cli.discoveries.length];
      }),
    );
    assert.deepEqual(
      outcomes,
      origins.map(() => [70, ["configuration_invalid"], 0]),
    );
    assert.deepEqual(node.requests, []);
  } finally {
    await node.close();
  }
});

void test("a Session credential never runs an attached operation through the operator's profile", async () => {
  const node = await startSessionNode(() => ({ ok: true, result: {} }));
  try {
    const cli = sessionCli([
      ["MAIA_SESSION_CREDENTIAL", sessionCredential()],
      ["MAIA_NODE_ORIGIN", node.origin],
    ]);
    assert.equal(
      await cli.run(["--json", "context", "show", "--attached"]),
      77,
    );
    assert.deepEqual(errorCodes(cli.stderr), ["role_denied"]);
    assert.deepEqual(cli.discoveries, []);
    assert.deepEqual(node.requests, []);
  } finally {
    await node.close();
  }
});

void test("a Session credential never addresses another Node with --node", async () => {
  const node = await startSessionNode(() => ({ ok: true, result: {} }));
  try {
    const cli = sessionCli([
      ["MAIA_SESSION_CREDENTIAL", sessionCredential()],
      ["MAIA_NODE_ORIGIN", node.origin],
    ]);
    assert.equal(
      await cli.run(["--json", "--node", "vps", "project", "list"]),
      77,
    );
    assert.deepEqual(errorCodes(cli.stderr), ["role_denied"]);
    assert.deepEqual(cli.discoveries, []);
    assert.deepEqual(node.requests, []);
  } finally {
    await node.close();
  }
});

void test("without a Session credential the CLI discovers the operator's Node", async () => {
  const cli = sessionCli([]);
  assert.equal(await cli.run(["--json", "status"]), 0);
  assert.equal(cli.discoveries.length, 1);
});

void test("the test node origin joins discovery in CLI test mode only", async () => {
  const origin = "http://127.0.0.2:47001";
  const testMode = sessionCli([
    ["MAIA_TEST_MODE", "1"],
    ["MAIA_HOME", runtimeRootHome("/tmp/maia-test-root")],
    ["MAIA_CLI_TEST_NODE_ORIGIN", origin],
  ]);
  assert.equal(await testMode.run(["--json", "status"]), 0);
  assert.deepEqual(testMode.discoveries, [{ origin }]);
  const product = sessionCli([["MAIA_CLI_TEST_NODE_ORIGIN", origin]]);
  assert.equal(await product.run(["--json", "status"]), 0);
  assert.deepEqual(product.discoveries, [{}]);
});

void test("an orphaned Session origin never discovers the operator", async () => {
  const cli = sessionCli([["MAIA_NODE_ORIGIN", "http://127.0.0.1:4100"]]);
  assert.notEqual(await cli.run(["--json", "status"]), 0);
  assert.equal(cli.discoveries.length, 0);
});
