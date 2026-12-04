import assert from "node:assert/strict";
import test from "node:test";

import { type Connection, MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import { type CliIo, makeCli } from "../index.js";
import {
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
} from "../testing/scripted-node.js";

import { runVendorLogin, vendorLoginArguments } from "./login.js";
import { UNSET_VARIABLE, withFakeVendors } from "./testing/vendor.js";

const nil = JSON.parse("null") as null;
const at = "2026-09-29T20:00:00.000Z";
const secretPath = "/Users/example/.maia/state/accounts/connection_01";
const connection = {
  configRoot: { kind: "maia-managed", path: secretPath },
  connectionId: "connection_01",
  createdAt: at,
  executor: "codex-cli",
  limitedUntil: nil,
  maxConcurrentSessions: 2,
  name: "codex-acme",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: at,
} as const satisfies Connection;
const redacted = { ...connection, configRoot: { kind: "maia-managed" } };
const receipt = (method: string, commandId: string, revision: string) => ({
  actorId: "actor_01",
  aggregateRevision: revision,
  commandId,
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: connection.connectionId, type: "connection" },
  updatedAt: at,
});
const creation = {
  commandId: "command_create",
  connection,
  delivery: "new",
  method: "connection.create",
  receipt: receipt("connection.create", "command_create", "1"),
};
const disabling = {
  commandId: "command_off",
  connection: { ...connection, revision: "2", state: "disabled" },
  delivery: "new",
  expectedRevision: "1",
  method: "connection.state.set",
  receipt: receipt("connection.state.set", "command_off", "2"),
};
const widening = {
  commandId: "command_cap",
  connection: { ...connection, maxConcurrentSessions: 64, revision: "2" },
  delivery: "new",
  expectedRevision: "1",
  method: "connection.capacity.set",
  receipt: receipt("connection.capacity.set", "command_cap", "2"),
};

const modelsListed = {
  connectionId: "connection_01",
  format: "openai",
  method: "connection.models.list",
  models: [
    { displayName: "Claude Sonnet 4.5", id: "anthropic/claude-sonnet-4.5" },
    { id: "openai/gpt-5" },
  ],
  omitted: 1,
  truncated: false,
} as const;

const fixture = (result: unknown, logins: unknown[] = []) =>
  Effect.gen(function* () {
    const stdout = yield* Ref.make<readonly string[]>([]);
    const stderr = yield* Ref.make<readonly string[]>([]);
    const requests = yield* Ref.make<readonly unknown[]>([]);
    const io: CliIo = {
      stderr: (text) => {
        Effect.runSync(Ref.update(stderr, (values) => [...values, text]));
      },
      stdout: (text) => {
        Effect.runSync(Ref.update(stdout, (values) => [...values, text]));
      },
    };
    const transport = {
      request: (envelope: {
        readonly messageId: string;
        readonly payload: unknown;
      }) =>
        Effect.runPromise(
          Ref.update(requests, (values) => [...values, envelope.payload]).pipe(
            Effect.as({
              correlationId: envelope.messageId,
              kind: "response" as const,
              messageId: "response_01",
              payload: { ok: true as const, result },
              protocolVersion: MAIA_PROTOCOL_VERSION,
            }),
          ),
        ),
    };
    const cli = makeCli(
      scriptedDependencies(scriptedConnector(scriptedConnection(transport)), {
        runVendorLogin: (value, options) =>
          Effect.sync(() => {
            logins.push({ connectionId: value.connectionId, options });
            return 0;
          }),
      }),
    );
    return {
      requests,
      run: (argv: readonly string[]) => cli(argv, "0.0.0", io),
      stderr,
      stdout,
    };
  });

const cases = [
  {
    argv: [
      "create",
      "--name",
      "codex-acme",
      "--harness",
      "codex-cli",
      "--root",
      "maia-managed",
      "--max-sessions",
      "2",
      "--command-id",
      "command_create",
    ],
    parameters: {
      commandId: "command_create",
      configRootKind: "maia-managed",
      executor: "codex-cli",
      maxConcurrentSessions: 2,
      name: "codex-acme",
    },
    result: creation,
    shown: { ...creation, connection: redacted },
  },
  {
    argv: ["list", "--limit", "5"],
    parameters: { limit: 5 },
    result: { items: [connection], method: "connection.list" },
    shown: { items: [redacted], method: "connection.list" },
  },
  {
    argv: ["models", "list", "--connection", "connection_01"],
    parameters: { connectionId: "connection_01" },
    result: modelsListed,
    shown: modelsListed,
  },
  {
    argv: ["show", "connection_01"],
    parameters: { connectionId: "connection_01" },
    result: { connection, method: "connection.show" },
    shown: { connection: redacted, method: "connection.show" },
  },
  {
    argv: [
      "disable",
      "connection_01",
      "--expected-revision",
      "1",
      "--command-id",
      "command_off",
    ],
    parameters: {
      commandId: "command_off",
      connectionId: "connection_01",
      expectedRevision: "1",
      state: "disabled",
    },
    result: disabling,
    shown: {
      ...disabling,
      connection: { ...disabling.connection, configRoot: redacted.configRoot },
    },
  },
  {
    argv: [
      "capacity",
      "set",
      "connection_01",
      "--max-sessions",
      "64",
      "--expected-revision",
      "1",
      "--command-id",
      "command_cap",
    ],
    parameters: {
      commandId: "command_cap",
      connectionId: "connection_01",
      expectedRevision: "1",
      maxConcurrentSessions: 64,
    },
    result: widening,
    shown: {
      ...widening,
      connection: { ...widening.connection, configRoot: redacted.configRoot },
    },
  },
] as const;

cases.forEach((entry) => {
  void test(`connection ${entry.argv[0]} maps to one SDK operation and never prints account paths`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* fixture(entry.result);
        assert.equal(
          yield* output.run(["--json", "connection", ...entry.argv]),
          0,
        );
        assert.deepEqual(yield* Ref.get(output.requests), [
          { method: entry.result.method, parameters: entry.parameters },
        ]);
        const printed = (yield* Ref.get(output.stdout)).join("");
        assert.deepEqual(JSON.parse(printed), {
          ok: true,
          result: { command: entry.result.method, result: entry.shown },
        });
        assert.ok(!printed.includes(secretPath));
        assert.deepEqual(yield* Ref.get(output.stderr), []);
      }),
    ));
});

void test("connection create still reads --executor as the deprecated spelling of --harness", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture(creation);
      assert.equal(
        yield* output.run([
          "--json",
          "connection",
          "create",
          "--name",
          "codex-acme",
          "--executor",
          "codex-cli",
          "--root",
          "maia-managed",
          "--command-id",
          "command_create",
        ]),
        0,
      );
      assert.deepEqual(yield* Ref.get(output.requests), [
        {
          method: creation.method,
          parameters: {
            commandId: "command_create",
            configRootKind: "maia-managed",
            executor: "codex-cli",
            name: "codex-acme",
          },
        },
      ]);
    }),
  ));

void test("vendor environment sets or unsets exactly the account variable", () =>
  withFakeVendors(
    { claudeConfigDirectory: "/x", codexHome: "/Users/example/.codex" },
    async (vendors) => {
      const claude = {
        ...connection,
        executor: "claude-code",
      } as const satisfies Connection;
      const signIn = async (account: Connection) => {
        assert.equal(
          await Effect.runPromise(
            runVendorLogin(account, { deviceCode: true }),
          ),
          0,
        );
        return vendors.lastRun();
      };
      const runs = [
        await signIn(connection),
        await signIn({
          ...connection,
          configRoot: { kind: "system-default" },
        }),
        await signIn(claude),
      ];
      assert.deepEqual(
        runs.map((run) => [
          run.command,
          run.codexHome,
          run.claudeConfigDirectory,
        ]),
        [
          ["codex", secretPath, "/x"],
          ["codex", UNSET_VARIABLE, "/x"],
          ["claude", "/Users/example/.codex", secretPath],
        ],
      );
      assert.deepEqual(vendorLoginArguments(connection, { deviceCode: true }), [
        "login",
        "--device-auth",
      ]);
      assert.deepEqual(vendorLoginArguments(claude, { deviceCode: true }), [
        "auth",
        "login",
      ]);
      assert.deepEqual(
        runs.map((run) => run.arguments_),
        ["login --device-auth", "login --device-auth", "auth login"],
      );
    },
  ));

const invalid = [
  ["create", "--name", "codex-acme"],
  [
    "create",
    "--name",
    "Bad Name",
    "--harness",
    "codex-cli",
    "--root",
    "maia-managed",
  ],
  ["create", "--name", "a", "--harness", "cursor", "--root", "maia-managed"],
  ["create", "--name", "a", "--harness", "codex-cli", "--root", "/tmp/x"],
  [
    "create",
    "--name",
    "a",
    "--harness",
    "codex-cli",
    "--root",
    "maia-managed",
    "--max-sessions",
    "65",
  ],
  ["list", "--limit", "101"],
  ["show"],
  ["enable", "connection_01"],
  ["capacity", "set", "connection_01", "--expected-revision", "1"],
  [
    "capacity",
    "set",
    "connection_01",
    "--max-sessions",
    "65",
    "--expected-revision",
    "1",
  ],
  ["capacity", "set", "connection_01", "--max-sessions", "4"],
  ["login"],
  ["remove", "connection_01"],
] as const;
invalid.forEach((argv, index) => {
  void test(`connection rejects malformed input case ${String(index)} before any request`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* fixture(creation);
        assert.notEqual(
          yield* output.run(["--json", "connection", ...argv]),
          0,
        );
        assert.deepEqual(yield* Ref.get(output.requests), []);
      }),
    ));
});

void test("connection models prints one model id per line and what it left out", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture(modelsListed);
      assert.equal(
        yield* output.run([
          "connection",
          "models",
          "list",
          "--connection",
          "connection_01",
        ]),
        0,
      );
      assert.equal(
        (yield* Ref.get(output.stdout)).join(""),
        "anthropic/claude-sonnet-4.5  Claude Sonnet 4.5\nopenai/gpt-5\n(1 entries without a usable id)\n",
      );
    }),
  ));

void test("connection models prints a vendor account's list and says when it has more", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({
        ...modelsListed,
        format: "executor",
        models: [{ displayName: "GPT-5.5", id: "gpt-5.5" }],
        omitted: 0,
        truncated: true,
      });
      assert.equal(
        yield* output.run([
          "connection",
          "models",
          "list",
          "--connection",
          "connection_01",
        ]),
        0,
      );
      assert.equal(
        (yield* Ref.get(output.stdout)).join(""),
        "gpt-5.5  GPT-5.5\n(the list has more models)\n",
      );
    }),
  ));
