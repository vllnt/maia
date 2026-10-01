import assert from "node:assert/strict";
import test from "node:test";

import { createLocalNodeClient, MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";
import { makeCliNodeOperations } from "../local-node/client.js";

import { makePortLeaseClient } from "./client.js";

const at = "2026-10-01T12:00:00.000Z";
const lease = {
  expiresAt: "2026-10-01T12:15:00.000Z",
  grantedAt: at,
  leaseId: "port_lease_01",
  owner: { kind: "session", sessionId: "session_01" },
  ports: [41_000, 41_001],
  purpose: "web",
  revision: "1",
  schemaVersion: "maia.port-lease/v1",
  state: "active",
  updatedAt: at,
} as const;
const receipt = (method: string, commandId: string, revision: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: revision,
  commandId,
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: lease.leaseId, type: "port_lease" },
  updatedAt: at,
});
const acquired = {
  commandId: "command_lease",
  delivery: "new",
  lease,
  method: "port.lease.acquire",
  receipt: receipt("port.lease.acquire", "command_lease", "1"),
};
const renewed = {
  commandId: "command_renew",
  delivery: "new",
  expectedRevision: "1",
  lease: { ...lease, expiresAt: "2026-10-01T12:20:00.000Z", revision: "2" },
  method: "port.lease.renew",
  receipt: receipt("port.lease.renew", "command_renew", "2"),
};
const released = {
  commandId: "command_release",
  delivery: "new",
  lease: {
    ...lease,
    endReason: "owner_released",
    revision: "2",
    state: "released",
  },
  method: "port.lease.release",
  receipt: receipt("port.lease.release", "command_release", "2"),
};
const listed = {
  items: [
    {
      lease,
      probes: [
        { inUse: true, port: 41_000 },
        { inUse: false, port: 41_001 },
      ],
    },
  ],
  method: "port.lease.list",
  range: { end: 41_999, start: 41_000 },
};

const fixture = (result: unknown) =>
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
    const node = makeCliNodeOperations({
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
      discoveryOptions: {},
    });
    const cli = makeCli(
      () => makePortLeaseClient(node) as unknown as CliDependencies,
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
      "lease",
      "--purpose",
      "web",
      "--session",
      "session_01",
      "--count",
      "2",
      "--preferred",
      "41000",
      "--command-id",
      "command_lease",
    ],
    parameters: {
      commandId: "command_lease",
      count: 2,
      preferred: 41_000,
      purpose: "web",
      sessionId: "session_01",
    },
    result: acquired,
  },
  {
    argv: [
      "renew",
      "port_lease_01",
      "--expected-revision",
      "1",
      "--command-id",
      "command_renew",
    ],
    parameters: {
      commandId: "command_renew",
      expectedRevision: "1",
      leaseId: "port_lease_01",
    },
    result: renewed,
  },
  {
    argv: ["release", "port_lease_01", "--command-id", "command_release"],
    parameters: { commandId: "command_release", leaseId: "port_lease_01" },
    result: released,
  },
  {
    argv: ["list", "--session", "session_01", "--limit", "10"],
    parameters: { limit: 10, sessionId: "session_01" },
    result: listed,
  },
] as const;

cases.forEach((entry) => {
  void test(`port ${entry.argv[0]} maps to one SDK operation and prints its result`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* fixture(entry.result);
        assert.equal(yield* output.run(["--json", "port", ...entry.argv]), 0);
        assert.deepEqual(yield* Ref.get(output.requests), [
          { method: entry.result.method, parameters: entry.parameters },
        ]);
        assert.deepEqual(JSON.parse((yield* Ref.get(output.stdout)).join("")), {
          ok: true,
          result: { command: entry.result.method, result: entry.result },
        });
        assert.deepEqual(yield* Ref.get(output.stderr), []);
      }),
    ));
});

void test("port text output marks ports in use and keeps one line per lease", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture(listed);
      assert.equal(yield* output.run(["port", "list"]), 0);
      assert.equal(
        (yield* Ref.get(output.stdout)).join(""),
        "port_lease_01\t41000*,41001\tactive\tsession:session_01\tweb\trevision=1\texpires=2026-10-01T12:15:00.000Z\n",
      );
    }),
  ));

void test("port rejects a missing purpose, a bad count and an unknown action before the Node", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture(acquired);
      assert.equal(yield* output.run(["--json", "port", "lease"]), 64);
      assert.equal(
        yield* output.run([
          "--json",
          "port",
          "lease",
          "--purpose",
          "web",
          "--count",
          "9",
        ]),
        64,
      );
      assert.equal(yield* output.run(["--json", "port", "grab"]), 64);
      assert.deepEqual(yield* Ref.get(output.requests), []);
      const errors = (yield* Ref.get(output.stderr)).map(
        (line) =>
          JSON.parse(line) as { readonly error: { readonly code: string } },
      );
      assert.deepEqual(
        errors.map((line) => line.error.code),
        ["invalid_argument", "invalid_argument", "invalid_argument"],
      );
    }),
  ));
