import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError, type MaiaTransport } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../../index.js";
import {
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";

const at = "2026-10-02T12:00:00.000Z";
const expiresAt = "2026-10-02T12:00:30.000Z";
const proof = "p".repeat(43);
const inputDigest = `sha256:${"b".repeat(64)}`;
const grantId = `grant_${"a".repeat(32)}`;
const poolId = `pool_${"c".repeat(32)}`;
const project = { id: "project_01", kind: "project" } as const;
const container = { id: "container_01", kind: "workspace" } as const;
const issued = {
  actorId: "actor_local_user",
  expiresAt,
  inputDigest,
  issuedAt: at,
  proof,
} as const;

const grant = {
  connectionId: "connection_01",
  createdAt: at,
  grantId,
  revision: "1",
  schemaVersion: "maia.connection/v1",
  scope: project,
  state: "active",
  updatedAt: at,
} as const;
const grantChange = {
  commandId: "command_grant",
  connectionId: "connection_01",
  granted: true,
  scope: project,
} as const;
const grantConfirmation = {
  ...grantChange,
  expectedRevision: "0",
  inputDigest,
  proof,
} as const;
const grantPreviewed = {
  ...grantConfirmation,
  ...issued,
  method: "connection.grant.set.preview",
} as const;
const receipt = (
  target: { id: string; type: string },
  method: string,
  commandId: string,
) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId,
    createdAt: at,
    eventCursor: "3",
    method,
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target,
    updatedAt: at,
  }) as const;
const grantConfirmed = {
  actorId: "actor_local_user",
  commandId: "command_grant",
  delivery: "new",
  expectedRevision: "0",
  grant,
  inputDigest,
  method: "connection.grant.set.confirm",
  receipt: receipt(
    { id: grantId, type: "connection_grant" },
    "connection.grant.set.confirm",
    "command_grant",
  ),
} as const;

const pool = {
  createdAt: at,
  members: ["connection_01", "connection_02"],
  mode: "rotate",
  poolId,
  revision: "1",
  schemaVersion: "maia.connection/v1",
  scope: container,
  updatedAt: at,
} as const;
const poolChange = {
  commandId: "command_pool",
  members: ["connection_01", "connection_02"],
  mode: "rotate",
  scope: container,
} as const;
const poolConfirmation = {
  ...poolChange,
  expectedRevision: "0",
  inputDigest,
  proof,
} as const;
const poolPreviewed = {
  ...poolConfirmation,
  ...issued,
  method: "connection.pool.set.preview",
} as const;
const poolConfirmed = {
  actorId: "actor_local_user",
  commandId: "command_pool",
  delivery: "new",
  expectedRevision: "0",
  inputDigest,
  method: "connection.pool.set.confirm",
  pool,
  receipt: receipt(
    { id: poolId, type: "connection_pool" },
    "connection.pool.set.confirm",
    "command_pool",
  ),
} as const;

/** The CLI over a scripted Node that records request payloads; stdin is `input` as JSON. */
const fixture = (
  transport: (requests: unknown[]) => MaiaTransport,
  input: unknown,
) => {
  const requests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: () => Effect.sync(() => JSON.stringify(input)),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(transport(requests))),
    ),
  );
  return {
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr,
    stdout,
  };
};

const answering = (answer: ScriptedAnswer, input?: unknown) =>
  fixture((requests) => scriptedTransport(() => answer, requests), input);

void test("grant list sends its filters and prints one row per grant", async () => {
  const output = answering({
    ok: true,
    result: { items: [grant], method: "connection.grant.list" },
  });
  assert.equal(
    await output.run([
      "connection",
      "grant",
      "list",
      "--connection",
      "connection_01",
      "--project",
      "project_01",
      "--state",
      "active",
      "--limit",
      "5",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "connection.grant.list",
      parameters: {
        connectionId: "connection_01",
        limit: 5,
        scope: project,
        state: "active",
      },
    },
  ]);
  assert.equal(
    output.stdout.join(""),
    `${grantId}\tconnection_01\tproject:project_01\tactive\trevision=1\n`,
  );
});

void test("an empty grant list says so and a bad state never reaches the Node", async () => {
  const empty = answering({
    ok: true,
    result: { items: [], method: "connection.grant.list" },
  });
  assert.equal(await empty.run(["connection", "grant", "list"]), 0);
  assert.equal(empty.stdout.join(""), "No grants.\n");
  const refused = answering({ ok: true, result: {} });
  assert.equal(
    await refused.run(["connection", "grant", "list", "--state", "gone"]),
    64,
  );
  assert.deepEqual(refused.requests, []);
});

void test("grant set previews a Project grant and its JSON carries the confirmation", async () => {
  const output = answering({ ok: true, result: grantPreviewed });
  assert.equal(
    await output.run([
      "--json",
      "connection",
      "grant",
      "set",
      "connection_01",
      "--project",
      "project_01",
      "--command-id",
      "command_grant",
      "--dry-run",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    { method: "connection.grant.set.preview", parameters: grantChange },
  ]);
  assert.deepEqual(JSON.parse(output.stdout.join("")), {
    ok: true,
    result: { command: "connection.grant.set.preview", result: grantPreviewed },
  });
});

void test("grant set text shows the current and proposed state without the proof", async () => {
  const output = answering({ ok: true, result: grantPreviewed });
  assert.equal(
    await output.run([
      "connection",
      "grant",
      "set",
      "connection_01",
      "--project",
      "project_01",
      "--command-id",
      "command_grant",
      "--dry-run",
    ]),
    0,
  );
  const text = output.stdout.join("");
  assert.equal(
    text,
    `connection_01\tproject:project_01\tnone\tcurrent\nconnection_01\tproject:project_01\tgrant\tproposed\tcommand=command_grant\texpires=${expiresAt}\n`,
  );
  assert.equal(text.includes(proof), false);
});

void test("--revoke and --container choose the change and the scope", async () => {
  const output = answering({
    ok: true,
    result: { ...grantPreviewed, granted: false, scope: container },
  });
  assert.equal(
    await output.run([
      "--json",
      "connection",
      "grant",
      "set",
      "connection_01",
      "--container",
      "container_01",
      "--revoke",
      "--command-id",
      "command_grant",
      "--dry-run",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "connection.grant.set.preview",
      parameters: { ...grantChange, granted: false, scope: container },
    },
  ]);
});

void test("grant set confirms a piped preview exactly and prints the receipt", async () => {
  const output = answering(
    { ok: true, result: grantConfirmed },
    grantPreviewed,
  );
  assert.equal(
    await output.run([
      "--json",
      "connection",
      "grant",
      "set",
      "--confirm-stdin",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    { method: "connection.grant.set.confirm", parameters: grantConfirmation },
  ]);
  const text = answering({ ok: true, result: grantConfirmed }, grantPreviewed);
  assert.equal(
    await text.run(["connection", "grant", "set", "--confirm-stdin"]),
    0,
  );
  assert.equal(
    text.stdout.join(""),
    `${grantId}\tconnection_01\tproject:project_01\tactive\trevision=1\treceipt_01\tnew\n`,
  );
});

void test("pool set previews its members as positionals and mode off needs none", async () => {
  const output = answering({ ok: true, result: poolPreviewed });
  assert.equal(
    await output.run([
      "--json",
      "connection",
      "pool",
      "set",
      "--container",
      "container_01",
      "--mode",
      "rotate",
      "--command-id",
      "command_pool",
      "--dry-run",
      "connection_01",
      "connection_02",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    { method: "connection.pool.set.preview", parameters: poolChange },
  ]);
  const off = answering({
    ok: true,
    result: { ...poolPreviewed, members: [], mode: "off" },
  });
  assert.equal(
    await off.run([
      "--json",
      "connection",
      "pool",
      "set",
      "--container",
      "container_01",
      "--mode",
      "off",
      "--command-id",
      "command_pool",
      "--dry-run",
    ]),
    0,
  );
  assert.deepEqual(off.requests, [
    {
      method: "connection.pool.set.preview",
      parameters: { ...poolChange, members: [], mode: "off" },
    },
  ]);
});

void test("pool set confirms a piped preview and pool list prints one row per pool", async () => {
  const confirmed = answering(
    { ok: true, result: poolConfirmed },
    poolPreviewed,
  );
  assert.equal(
    await confirmed.run(["connection", "pool", "set", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(confirmed.requests, [
    { method: "connection.pool.set.confirm", parameters: poolConfirmation },
  ]);
  assert.equal(
    confirmed.stdout.join(""),
    `${poolId}\tcontainer:container_01\trotate\tconnection_01,connection_02\trevision=1\treceipt_01\tnew\n`,
  );
  const listed = answering({
    ok: true,
    result: { items: [pool], method: "connection.pool.list" },
  });
  assert.equal(
    await listed.run([
      "connection",
      "pool",
      "list",
      "--container",
      "container_01",
    ]),
    0,
  );
  assert.deepEqual(listed.requests, [
    {
      method: "connection.pool.list",
      parameters: { limit: 20, scope: container },
    },
  ]);
});

/** A Node that previews `previewed` and confirms with `confirmed`, recording each request. */
const sequenced = (previewed: object, confirmed: object, input?: unknown) =>
  fixture(
    (requests) =>
      scriptedTransport(
        (payload) => ({
          ok: true,
          result: String(Reflect.get(new Object(payload), "method")).endsWith(
            ".preview",
          )
            ? previewed
            : confirmed,
        }),
        requests,
      ),
    input,
  );

void test("grant and pool set confirm a preview of a current grant or pool without it, piped or with --yes", async () => {
  const cases = [
    {
      argv: [
        "connection",
        "grant",
        "set",
        "connection_01",
        "--project",
        "project_01",
        "--command-id",
        "command_grant",
      ],
      change: grantChange,
      confirmation: grantConfirmation,
      confirmed: grantConfirmed,
      noun: "grant",
      previewed: { ...grantPreviewed, current: grant },
    },
    {
      argv: [
        "connection",
        "pool",
        "set",
        "--container",
        "container_01",
        "--mode",
        "rotate",
        "--command-id",
        "command_pool",
        "connection_01",
        "connection_02",
      ],
      change: poolChange,
      confirmation: poolConfirmation,
      confirmed: poolConfirmed,
      noun: "pool",
      previewed: { ...poolPreviewed, current: pool },
    },
  ];
  await Promise.all(
    cases.map(
      async ({ argv, change, confirmation, confirmed, noun, previewed }) => {
        const confirm = {
          method: `connection.${noun}.set.confirm`,
          parameters: confirmation,
        };
        const piped = sequenced(previewed, confirmed, previewed);
        assert.equal(
          await piped.run(["connection", noun, "set", "--confirm-stdin"]),
          0,
          piped.stderr.join(""),
        );
        assert.deepEqual(piped.requests, [confirm]);
        const yes = sequenced(previewed, confirmed);
        assert.equal(await yes.run([...argv, "--yes"]), 0, yes.stderr.join(""));
        assert.deepEqual(yes.requests, [
          { method: `connection.${noun}.set.preview`, parameters: change },
          confirm,
        ]);
      },
    ),
  );
});

void test("bad scopes, modes and confirmations are refused before the Node", async () => {
  const output = answering({ ok: true, result: grantPreviewed });
  const codes = await Promise.all(
    [
      ["grant", "set", "connection_01", "--dry-run"],
      [
        "grant",
        "set",
        "connection_01",
        "--project",
        "project_01",
        "--container",
        "container_01",
        "--dry-run",
      ],
      ["grant", "set", "--project", "project_01", "--dry-run"],
      ["pool", "set", "--project", "project_01", "--mode", "all", "--dry-run"],
      ["pool", "set", "--project", "project_01", "--dry-run"],
    ].map((tokens) => output.run(["--json", "connection", ...tokens])),
  );
  assert.deepEqual(codes, [64, 64, 64, 64, 64]);
  assert.deepEqual(output.requests, []);
  const inexact = await Promise.all(
    [{ ...grantConfirmation, proof: "short" }, grantChange].map(
      async (input) => {
        const refused = answering({ ok: true, result: grantConfirmed }, input);
        const code = await refused.run([
          "--json",
          "connection",
          "grant",
          "set",
          "--confirm-stdin",
        ]);
        return [code, refused.requests.length];
      },
    ),
  );
  assert.deepEqual(inexact, [
    [64, 0],
    [64, 0],
  ]);
});

void test("an unknown confirmation outcome names its command id to reconcile", async () => {
  const output = fixture(
    (requests) => ({
      request: (envelope) => {
        requests.push(envelope.payload);
        return Promise.reject(new MaiaClientError("outcome_unknown", "Lost."));
      },
    }),
    grantPreviewed,
  );
  assert.equal(
    await output.run([
      "--json",
      "connection",
      "grant",
      "set",
      "--confirm-stdin",
    ]),
    76,
  );
  assert.deepEqual(JSON.parse(output.stderr.join("")), {
    error: {
      code: "outcome_unknown",
      message: "Local request outcome unknown.",
      retryable: false,
    },
    ok: false,
    recovery: { commandId: "command_grant" },
  });
});
