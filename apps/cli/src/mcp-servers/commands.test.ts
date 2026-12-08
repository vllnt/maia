import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../index.js";
import {
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const at = "2026-12-06T12:00:00.000Z";
const digest = `sha256:${"c".repeat(64)}`;
const proof = "q".repeat(43);
const transport = {
  args: ["--quiet", "a,b"],
  command: "/opt/echo/bin/echo-mcp",
  kind: "stdio",
} as const;
const record = {
  actorId: "actor_local_user",
  createdAt: at,
  name: "echo",
  revision: "1",
  schemaVersion: "maia.mcp-server/v1",
  state: "active",
  transport,
  updatedAt: at,
} as const;
const adding = { kind: "add", server: { name: "echo", transport } } as const;
const removing = {
  expectedRevision: "1",
  kind: "remove",
  name: "echo",
} as const;
const previewOf = (change: typeof adding | typeof removing) => ({
  actorId: "actor_local_user",
  change,
  commandId: "command_mcp",
  ...(change.kind === "add" ? {} : { current: record }),
  expiresAt: "2026-12-06T12:00:30.000Z",
  inputDigest: digest,
  issuedAt: at,
  method: "mcp.servers.change.preview",
  proof,
});
const removed = {
  actorId: "actor_local_user",
  commandId: "command_mcp",
  delivery: "new",
  inputDigest: digest,
  kind: "remove",
  method: "mcp.servers.change.confirm",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "2",
    commandId: "command_mcp",
    createdAt: at,
    eventCursor: "3",
    method: "mcp.servers.change.confirm",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "echo", type: "mcp_server" },
    updatedAt: at,
  },
  server: { ...record, revision: "2", state: "removed" },
};

const fixture = (
  answer: (payload: unknown) => ScriptedAnswer,
  input?: unknown,
) => {
  const requests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: () => Effect.succeed(JSON.stringify(input ?? {})),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(scriptedTransport(answer, requests)),
      ),
    ),
  );
  return {
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr,
    stdout,
  };
};

const answering = (result: unknown, input?: unknown) =>
  fixture(() => ({ ok: true, result }), input);

void test("mcp server list prints one line per server", async () => {
  const output = answering({ items: [record], method: "mcp.servers.list" });
  assert.equal(await output.run(["mcp", "server", "list"]), 0);
  assert.deepEqual(output.requests, [
    { method: "mcp.servers.list", parameters: {} },
  ]);
  assert.match(
    output.stdout.join(""),
    /echo +1 +stdio +\/opt\/echo\/bin\/echo-mcp --quiet a,b/u,
  );
});

void test("mcp server add --dry-run keeps each --arg whole and in order, and the proof out of text", async () => {
  const flags = [
    "echo",
    "--command",
    "/opt/echo/bin/echo-mcp",
    "--arg",
    "--quiet",
    "--arg=a,b",
    "--command-id",
    "command_mcp",
    "--dry-run",
  ];
  const json = answering(previewOf(adding));
  assert.equal(await json.run(["--json", "mcp", "server", "add", ...flags]), 0);
  assert.deepEqual(json.requests, [
    {
      method: "mcp.servers.change.preview",
      parameters: { change: adding, commandId: "command_mcp" },
    },
  ]);
  const text = answering(previewOf(adding));
  assert.equal(await text.run(["mcp", "server", "add", ...flags]), 0);
  assert.match(text.stdout.join(""), /stdio=\/opt\/echo\/bin\/echo-mcp/u);
  assert.equal(text.stdout.join("").includes(proof), false);
});

void test("mcp server add refuses both or neither transport, and a relative command, before any request", async () => {
  const refusals = [
    ["echo", "--dry-run"],
    [
      "echo",
      "--command",
      "/opt/echo",
      "--url",
      "https://tools.example/mcp",
      "--dry-run",
    ],
    ["echo", "--url", "https://tools.example/mcp", "--arg", "x", "--dry-run"],
    ["echo", "--command", "echo-mcp", "--dry-run"],
  ];
  await Promise.all(
    refusals.map(async (flags) => {
      const output = answering({});
      assert.notEqual(
        await output.run(["mcp", "server", "add", ...flags]),
        0,
        flags.join(" "),
      );
      assert.deepEqual(output.requests, [], flags.join(" "));
    }),
  );
});

void test("mcp server remove --yes previews, then confirms the exact preview and prints the receipt", async () => {
  const output = fixture((payload) => ({
    ok: true,
    result:
      Reflect.get(new Object(payload), "method") ===
      "mcp.servers.change.preview"
        ? previewOf(removing)
        : removed,
  }));
  assert.equal(
    await output.run([
      "mcp",
      "server",
      "remove",
      "echo",
      "--expected-revision",
      "1",
      "--command-id",
      "command_mcp",
      "--yes",
    ]),
    0,
  );
  assert.deepEqual(Reflect.get(new Object(output.requests[1]), "parameters"), {
    change: removing,
    commandId: "command_mcp",
    inputDigest: digest,
    proof,
  });
  assert.equal(output.stdout.join(""), "echo\tremoved\t2\treceipt_01\tnew\n");
});

void test("mcp server remove --confirm-stdin refuses a piped add preview", async () => {
  const output = answering({}, previewOf(adding));
  assert.notEqual(
    await output.run(["mcp", "server", "remove", "--confirm-stdin"]),
    0,
  );
  assert.match(output.stderr.join(""), /maia mcp server add --confirm-stdin/u);
  assert.deepEqual(output.requests, []);
});
