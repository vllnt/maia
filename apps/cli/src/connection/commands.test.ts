import assert from "node:assert/strict";
import test from "node:test";

import {
  type Connection,
  createLocalNodeClient,
  MAIA_PROTOCOL_VERSION,
} from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";
import { makeCliNodeOperations } from "../local-node/client.js";

import { makeConnectionClient } from "./client.js";
import { vendorEnvironment, vendorLoginArguments } from "./login.js";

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
  connection: { ...connection, maxConcurrentSessions: 16, revision: "2" },
  delivery: "new",
  expectedRevision: "1",
  method: "connection.capacity.set",
  receipt: receipt("connection.capacity.set", "command_cap", "2"),
};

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
    const client = createLocalNodeClient({
      request: (envelope) =>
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
    });
    const cli = makeCli(
      (profile): CliDependencies =>
        ({
          ...makeConnectionClient(
            makeCliNodeOperations({
              connector: () =>
                Promise.resolve({
                  client,
                  get descriptor(): never {
                    throw new Error("Unexpected descriptor access.");
                  },
                  get status(): never {
                    throw new Error("Unexpected status read.");
                  },
                }),
              discoveryOptions: {
                ...(profile === undefined ? {} : { profile }),
              },
            }),
          ),
          runVendorLogin: (value, options) => {
            logins.push({ connectionId: value.connectionId, options });
            return Promise.resolve(0);
          },
        }) as CliDependencies,
    );
    return {
      requests,
      run: (argv: readonly string[]) =>
        Effect.promise(() => cli(argv, "0.0.0", io)),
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
      "--executor",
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
      "limit",
      "connection_01",
      "--max-sessions",
      "16",
      "--expected-revision",
      "1",
      "--command-id",
      "command_cap",
    ],
    parameters: {
      commandId: "command_cap",
      connectionId: "connection_01",
      expectedRevision: "1",
      maxConcurrentSessions: 16,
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

void test("connection login shows the account then runs the vendor sign-in", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const logins: unknown[] = [];
      const output = yield* fixture(
        { connection, method: "connection.show" },
        logins,
      );
      assert.equal(
        yield* output.run([
          "--json",
          "connection",
          "login",
          "connection_01",
          "--device-code",
        ]),
        0,
      );
      assert.deepEqual(logins, [
        { connectionId: "connection_01", options: { deviceCode: true } },
      ]);
      const printed = (yield* Ref.get(output.stdout)).join("");
      assert.ok(printed.includes("connection.login"));
      assert.ok(!printed.includes(secretPath));
    }),
  ));

void test("disabled connections refuse sign-in before the vendor CLI runs", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const logins: unknown[] = [];
      const output = yield* fixture(
        {
          connection: { ...connection, state: "disabled" },
          method: "connection.show",
        },
        logins,
      );
      assert.notEqual(
        yield* output.run(["--json", "connection", "login", "connection_01"]),
        0,
      );
      assert.deepEqual(logins, []);
    }),
  ));

const environment = (entries: readonly (readonly [string, string])[]) =>
  Object.fromEntries(entries);
void test("vendor environment sets or unsets exactly the account variable", () => {
  const base = environment([
    ["CODEX_HOME", "/Users/example/.codex"],
    ["PATH", "/usr/bin"],
  ]);
  assert.deepEqual(
    vendorEnvironment(connection, base),
    environment([
      ["PATH", "/usr/bin"],
      ["CODEX_HOME", secretPath],
    ]),
  );
  assert.deepEqual(
    vendorEnvironment(
      { ...connection, configRoot: { kind: "system-default" } },
      base,
    ),
    environment([["PATH", "/usr/bin"]]),
  );
  const claude = {
    ...connection,
    executor: "claude-code",
  } as const satisfies Connection;
  assert.deepEqual(
    vendorEnvironment(
      claude,
      environment([
        ["CLAUDE_CONFIG_DIR", "/x"],
        ["PATH", "/usr/bin"],
      ]),
    ),
    environment([
      ["PATH", "/usr/bin"],
      ["CLAUDE_CONFIG_DIR", secretPath],
    ]),
  );
  assert.deepEqual(vendorLoginArguments(connection, { deviceCode: true }), [
    "login",
    "--device-auth",
  ]);
  assert.deepEqual(vendorLoginArguments(claude, { deviceCode: true }), [
    "auth",
    "login",
  ]);
});

const invalid = [
  ["create", "--name", "codex-acme"],
  [
    "create",
    "--name",
    "Bad Name",
    "--executor",
    "codex-cli",
    "--root",
    "maia-managed",
  ],
  ["create", "--name", "a", "--executor", "cursor", "--root", "maia-managed"],
  ["create", "--name", "a", "--executor", "codex-cli", "--root", "/tmp/x"],
  [
    "create",
    "--name",
    "a",
    "--executor",
    "codex-cli",
    "--root",
    "maia-managed",
    "--max-sessions",
    "17",
  ],
  ["list", "--limit", "101"],
  ["show"],
  ["enable", "connection_01"],
  ["limit", "connection_01", "--expected-revision", "1"],
  [
    "limit",
    "connection_01",
    "--max-sessions",
    "17",
    "--expected-revision",
    "1",
  ],
  ["limit", "connection_01", "--max-sessions", "4"],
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
