import assert from "node:assert/strict";
import test from "node:test";

import type { Connection } from "@maiaos/sdk";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";

const nil = JSON.parse("null") as null;
const at = "2026-10-01T10:00:00.000Z";
const account = (overrides: Partial<Connection> = {}): Connection => ({
  configRoot: { kind: "maia-managed", path: "/private/maia/accounts/c1" },
  connectionId: "connection_c1",
  createdAt: at,
  executor: "claude-code",
  limitedUntil: nil,
  maxConcurrentSessions: 2,
  name: "claude-1",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: at,
  ...overrides,
});

type Calls = { readonly input: unknown; readonly method: string }[];

const ok = <TValue>(value: TValue) =>
  Promise.resolve({ ok: true as const, value });

const harness = (existing: readonly Connection[], loginStatus = 0) => {
  const calls: Calls = [];
  const output: string[] = [];
  const io: CliIo = {
    stderr: (text) => output.push(text),
    stdout: (text) => output.push(text),
  };
  const dependencies = {
    createConnection: (input: {
      readonly executor: Connection["executor"];
      readonly name: string;
    }) => {
      calls.push({ input, method: "create" });
      const created = account({ executor: input.executor, name: input.name });
      return ok({ connection: created, method: "connection.create" });
    },
    listConnections: (input: unknown) => {
      calls.push({ input, method: "list" });
      return ok({ items: existing, method: "connection.list" });
    },
    runVendorLogin: (connection: Connection) => {
      calls.push({ input: connection.connectionId, method: "vendor-login" });
      return Promise.resolve(loginStatus);
    },
    showConnection: (input: { readonly connectionId: string }) => {
      calls.push({ input, method: "show" });
      return ok({
        connection: account({ revision: "3" }),
        method: "connection.show",
      });
    },
    showConnectionUsage: (input: unknown) => {
      calls.push({ input, method: "usage" });
      return ok({
        connection: account({
          executor: "codex-cli",
          usage: {
            checkedAt: at,
            windows: [{ id: "primary", kind: "session", usedPercent: 40 }],
          },
        }),
        method: "connection.usage.show",
      });
    },
    startConnectionLogin: (input: unknown) => {
      calls.push({ input, method: "signin" });
      return ok({
        commandId: "command_s",
        connection: account({ revision: "4" }),
        delivery: "new",
        expectedRevision: "3",
        login: {
          expiresAt: at,
          loginId: "login_1",
          userCode: "ABCD",
          verificationUrl: "https://auth.example/device",
        },
        method: "connection.login.start",
        receipt: {},
      });
    },
  } as unknown as CliDependencies;
  const run = (argv: readonly string[]) =>
    makeCli(dependencies)(argv, "0.0.0", io);
  return { calls, output, run };
};

void test("connection add creates a Maia-managed account and signs it in", async () => {
  const { calls, output, run } = harness([]);
  assert.equal(
    await run(["--json", "connection", "add", "claude", "--name=claude-1"]),
    0,
  );
  assert.deepEqual(
    calls.map((call) => call.method),
    ["list", "create", "vendor-login"],
  );
  assert.deepEqual(calls[1]?.input, {
    commandId: (calls[1]?.input as { commandId: string }).commandId,
    configRootKind: "maia-managed",
    executor: "claude-code",
    name: "claude-1",
  });
  const printed = JSON.parse(output.join(""));
  assert.equal(printed.result.command, "connection.add");
  assert.equal(printed.result.result.connection.configRoot.path, undefined);
});

void test("connection add on an existing name signs it in again, and Codex reads usage", async () => {
  const { calls, run } = harness([
    account({
      connectionId: "connection_x1",
      executor: "codex-cli",
      name: "codex-1",
    }),
  ]);
  assert.equal(
    await run([
      "--json",
      "connection",
      "add",
      "codex",
      "--name",
      "codex-1",
      "--device-code",
    ]),
    0,
  );
  assert.deepEqual(
    calls.map((call) => call.method),
    ["list", "vendor-login", "usage"],
  );
  assert.deepEqual(calls[2]?.input, {
    connectionId: "connection_x1",
    refresh: true,
  });
});

void test("connection add refuses another vendor's account, the default login and a failed sign-in", async () => {
  const wrong = harness([account()]);
  assert.notEqual(
    await wrong.run(["connection", "add", "codex", "--name", "claude-1"]),
    0,
  );
  assert.ok(!wrong.calls.some((call) => call.method === "vendor-login"));
  const system = harness([account({ configRoot: { kind: "system-default" } })]);
  assert.notEqual(
    await system.run(["connection", "add", "claude", "--name", "claude-1"]),
    0,
  );
  assert.ok(!system.calls.some((call) => call.method === "vendor-login"));
  const failed = harness([], 1);
  assert.notEqual(
    await failed.run([
      "--json",
      "connection",
      "add",
      "claude",
      "--name",
      "claude-2",
    ]),
    0,
  );
  assert.match(failed.output.join(""), /login_failed/u);
  assert.notEqual(
    await failed.run(["connection", "add", "gemini", "--name", "x"]),
    0,
  );
});

void test("connection usage and signin accept the account name", async () => {
  const { calls, output, run } = harness([account()]);
  assert.equal(
    await run(["--json", "connection", "usage", "claude-1", "--refresh"]),
    0,
  );
  assert.deepEqual(calls.at(-1)?.input, {
    connectionId: "connection_c1",
    refresh: true,
  });
  assert.equal(
    await run(["connection", "signin", "claude-1", "--device-code"]),
    0,
  );
  const signin = calls.find((call) => call.method === "signin")
    ?.input as Record<string, unknown>;
  assert.equal(signin.connectionId, "connection_c1");
  assert.equal(signin.expectedRevision, "3");
  assert.equal(signin.flow, "device-code");
  assert.match(
    output.join(""),
    /Open https:\/\/auth\.example\/device and enter ABCD/u,
  );
  const missing = harness([]);
  assert.notEqual(await missing.run(["connection", "usage", "nobody"]), 0);
});
