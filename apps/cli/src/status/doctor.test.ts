import assert from "node:assert/strict";
import test from "node:test";

import type { ConnectionDetectResult, ConnectionListResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";

import type {
  CliDependencies,
  CliDependencyResolver,
  CliIo,
} from "../index.js";
import { makeTestCli } from "../testing/cli.js";
import { NODE_STATUS } from "../testing/node-status.js";

const codex = (
  overrides: Partial<ConnectionDetectResult["executors"][number]>,
): ConnectionDetectResult["executors"][number] => ({
  accountKind: "chatgpt",
  auth: "vendor-login",
  binary: {
    found: true,
    onNodePath: true,
    path: "/usr/local/bin/codex",
    version: "0.160.0",
  },
  executableApproved: true,
  executor: "codex-cli",
  ...overrides,
});

const detected = (
  codexItem: ConnectionDetectResult["executors"][number],
): ConnectionDetectResult => ({
  executors: [
    {
      auth: "unknown",
      binary: { found: false },
      executableApproved: false,
      executor: "claude-code",
    },
    codexItem,
  ],
  method: "connection.detect",
});

const accounts = (
  items: ConnectionListResult["items"],
): ConnectionListResult => ({ items, method: "connection.list" });

const run = async (
  dependencies: Partial<CliDependencies>,
  argv: readonly string[] = ["--json", "doctor"],
) => {
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: constVoid,
    stdout: (text) => stdout.push(text),
  };
  const code = await makeTestCli(dependencies as CliDependencies)(
    argv,
    "1.0.0",
    io,
  );
  return { code, stdout: stdout.join("") };
};

const checksOf = (stdout: string) =>
  (
    JSON.parse(stdout) as {
      readonly result: {
        readonly checks: readonly {
          readonly code: string;
          readonly ok: boolean;
        }[];
      };
    }
  ).result.checks.map((check) => [check.code, check.ok]);

void test("doctor passes when the Node runs and a worker has an account and an approved executable", async () => {
  const { code, stdout } = await run({
    detectConnections: () =>
      Effect.succeed({
        ok: true,
        value: detected(
          codex({
            connection: {
              connectionId: "connection_01",
              name: "codex",
              state: "enabled",
            },
          }),
        ),
      }),
    listConnections: () => Effect.succeed({ ok: true, value: accounts([]) }),
    readStatus: () => Effect.succeed(NODE_STATUS),
  });
  assert.equal(code, 0);
  assert.deepEqual(checksOf(stdout), [
    ["cli", true],
    ["node", true],
    ["claude-code", true],
    ["codex-cli.account", true],
    ["codex-cli.executable", true],
  ]);
});

void test("doctor names the next command for each failure, and stops at an unreachable Node", async () => {
  const missing = await run(
    {
      detectConnections: () =>
        Effect.succeed({
          ok: true,
          value: detected(codex({ executableApproved: false })),
        }),
      listConnections: () => Effect.succeed({ ok: true, value: accounts([]) }),
      readStatus: () => Effect.succeed(NODE_STATUS),
    },
    ["doctor"],
  );
  assert.equal(missing.code, 70);
  assert.match(
    missing.stdout,
    /codex-cli\.account: failed; next: maia setup, or maia login codex\n/u,
  );
  assert.match(
    missing.stdout,
    /codex-cli\.executable: failed; next: maia integration plan codex\n/u,
  );
  assert.match(
    missing.stdout,
    /worker: failed \(no Claude Code or Codex worker is ready\)/u,
  );

  const offline = await run({
    readStatus: () => Effect.fail(new Error("refused")),
  });
  assert.equal(offline.code, 70);
  assert.deepEqual(checksOf(offline.stdout), [
    ["cli", true],
    ["node", false],
  ]);
  assert.match(offline.stdout, /"next":"maia-node"/u);
});

/** A doctor run whose Node reports this Codex worker prompt check. */
const withPrompt = (
  workerPrompt?: ConnectionDetectResult["executors"][number]["workerPrompt"],
  version?: string,
) =>
  run(
    {
      detectConnections: () =>
        Effect.succeed({
          ok: true,
          value: detected(
            codex({
              binary: {
                found: true,
                onNodePath: true,
                path: "/usr/local/bin/codex",
                ...(version === undefined ? {} : { version }),
              },
              connection: {
                connectionId: "connection_01",
                name: "codex",
                state: "enabled",
              },
              ...(workerPrompt === undefined ? {} : { workerPrompt }),
            }),
          ),
        }),
      listConnections: () => Effect.succeed({ ok: true, value: accounts([]) }),
      readStatus: () => Effect.succeed(NODE_STATUS),
    },
    ["doctor"],
  );

void test("doctor shows the Node's Codex worker prompt check and fails when the keys stop working", async () => {
  const ok = await withPrompt("ok", "0.160.0");
  assert.equal(ok.code, 0);
  assert.match(ok.stdout, /codex-cli\.worker-prompt: ok\n/u);

  const inconclusive = await withPrompt("inconclusive", "0.160.0");
  assert.equal(inconclusive.code, 0);
  assert.match(
    inconclusive.stdout,
    /codex-cli\.worker-prompt: ok \(probe inconclusive\)\n/u,
  );

  const failed = await withPrompt("failed", "0.161.0");
  assert.equal(failed.code, 70);
  assert.match(
    failed.stdout,
    /codex-cli\.worker-prompt: failed \(skills\.\* keys no longer honored by Codex 0\.161\.0\); next: update Maia\n/u,
  );
  const unversioned = await withPrompt("failed");
  assert.match(unversioned.stdout, /honored by this Codex\)/u);

  const older = await withPrompt();
  assert.doesNotMatch(older.stdout, /worker-prompt/u);
});

void test("doctor --node checks that Node and labels the checks of this machine", async () => {
  const bound: (string | undefined)[] = [];
  const dependencies: CliDependencyResolver = (_profile, remote) => {
    bound.push(remote?.name);
    const members: Partial<CliDependencies> = {
      detectConnections: () =>
        Effect.succeed({ ok: true, value: detected(codex({})) }),
      listConnections: () => Effect.succeed({ ok: true, value: accounts([]) }),
      readStatus: () => Effect.succeed(NODE_STATUS),
    };
    return members as CliDependencies;
  };
  const output = async (argv: readonly string[]) => {
    const stdout: string[] = [];
    await makeTestCli(dependencies)(argv, "1.0.0", {
      stderr: constVoid,
      stdout: (text) => stdout.push(text),
    });
    return stdout.join("");
  };
  const json = JSON.parse(
    await output(["--node", "edge", "--json", "doctor"]),
  ) as {
    readonly result: {
      readonly checks: readonly {
        readonly code: string;
        readonly scope: string;
      }[];
      readonly node: string;
    };
  };
  assert.deepEqual(bound, ["edge"]);
  assert.equal(json.result.node, "edge");
  assert.deepEqual(
    json.result.checks.map((check) => [check.code, check.scope]),
    [
      ["cli", "machine"],
      ["node", "node"],
      ["claude-code", "node"],
      ["codex-cli.account", "node"],
      ["codex-cli.executable", "node"],
      ["worker", "node"],
    ],
  );
  const text = await output(["--node", "edge", "doctor"]);
  assert.match(
    text,
    /^Maia doctor failed \(Node edge\)\n {2}cli \(this machine\): ok \(1\.0\.0\)\n/u,
  );
});

/** A doctor run whose Node reports the maia its Sessions run, with ready Codex. */
const withSessionCli = (
  sessionCli?: ConnectionDetectResult["sessionCli"],
  asked: unknown[] = [],
) =>
  run(
    {
      detectConnections: (parameters) => {
        asked.push(parameters);
        return Effect.succeed({
          ok: true,
          value: {
            ...detected(
              codex({
                connection: {
                  connectionId: "connection_01",
                  name: "codex",
                  state: "enabled",
                },
              }),
            ),
            ...(sessionCli === undefined ? {} : { sessionCli }),
          },
        });
      },
      listConnections: () => Effect.succeed({ ok: true, value: accounts([]) }),
      readStatus: () => Effect.succeed(NODE_STATUS),
    },
    ["doctor"],
  );

void test("doctor fails on a broken or missing maia a Session would run, in one sentence with the fix", async () => {
  const asked: unknown[] = [];
  const broken = await withSessionCli(
    { path: "/opt/old/bin/maia", state: "broken" },
    asked,
  );
  assert.deepEqual(asked, [{ sessionCli: true }]);
  assert.equal(broken.code, 70);
  assert.match(
    broken.stdout,
    /session-cli: failed \(the maia Sessions run, \/opt\/old\/bin\/maia, does not start\); next: fix or remove \/opt\/old\/bin\/maia, then restart the Node\n/u,
  );
  const missing = await withSessionCli({ state: "missing" });
  assert.equal(missing.code, 70);
  assert.match(
    missing.stdout,
    /session-cli: failed \(Sessions find no maia on the Node's PATH\); next: install the Maia CLI on the Node's PATH, then restart the Node\n/u,
  );
  const mismatched = await withSessionCli({
    nodeVersion: "0.1.0",
    path: "/opt/old/bin/maia",
    state: "mismatched",
    version: "0.0.9",
  });
  assert.equal(mismatched.code, 70);
  assert.match(
    mismatched.stdout,
    /session-cli: failed \(the maia Sessions run, \/opt\/old\/bin\/maia, is 0\.0\.9 and this Node is 0\.1\.0\); next: put this Node's maia first on its PATH or remove \/opt\/old\/bin\/maia, then restart the Node\n/u,
  );
  const unnamed = await withSessionCli({
    nodeVersion: "0.1.0",
    path: "/opt/old/bin/maia",
    state: "mismatched",
  });
  assert.match(
    unnamed.stdout,
    /session-cli: failed \(the maia Sessions run, \/opt\/old\/bin\/maia, names no version and this Node is 0\.1\.0\); next: put this Node's maia first/u,
  );
  const ok = await withSessionCli({ path: "/opt/maia/bin/maia", state: "ok" });
  assert.equal(ok.code, 0);
  assert.match(ok.stdout, /session-cli: ok \(\/opt\/maia\/bin\/maia\)\n/u);
  const older = await withSessionCli();
  assert.equal(older.code, 0);
  assert.doesNotMatch(older.stdout, /session-cli/u);
});
