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

const bind = { address: "100.64.0.7", port: 7788 } as const;
const digest = "c".repeat(64);
const proof = "q".repeat(43);
const validUntil = "2026-11-19T10:00:30.000Z";
const previewOf = (change: { readonly bind?: typeof bind }) =>
  ({
    change,
    commandId: "command_reach",
    inputDigest: digest,
    method: "node.reach.preview",
    proof,
    revision: "0",
    // D-238: the Node names the transport of a bind in the preview.
    ...(change.bind === undefined
      ? {}
      : { transport: "cleartext-http" as const }),
    validUntil,
  }) as const;
const confirmed = {
  applied: { state: "listening" },
  bind,
  method: "node.reach.confirm",
  receiptId: "receipt_01",
  replayed: false,
  revision: "1",
} as const;
const UNENCRYPTED =
  /unencrypted HTTP, no TLS.*encrypted overlay.*trusted segment/u;

const fixture = (
  answer: (method: string) => ScriptedAnswer,
  options: { readonly input?: unknown; readonly prompt?: string } = {},
) => {
  const requests: { readonly method: string; readonly parameters: unknown }[] =
    [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    ...(options.prompt === undefined
      ? {}
      : {
          interactive: true,
          prompt: () => Effect.succeed(options.prompt),
        }),
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: () => Effect.succeed(JSON.stringify(options.input ?? {})),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(
          scriptedTransport(
            (payload) =>
              answer(String(Reflect.get(new Object(payload), "method"))),
            requests,
          ),
        ),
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

const answering = (result: unknown, options?: Parameters<typeof fixture>[1]) =>
  fixture(() => ({ ok: true, result }), options);

void test("node reach show prints the live state and the address", async () => {
  const output = answering({
    bind,
    method: "node.reach.show",
    revision: "1",
    state: "listening",
  });
  assert.equal(await output.run(["node", "reach", "show"]), 0);
  assert.deepEqual(output.requests, [
    { method: "node.reach.show", parameters: {} },
  ]);
  assert.match(output.stdout.join(""), /State: +listening/u);
  assert.match(output.stdout.join(""), /Address: +100\.64\.0\.7:7788/u);
});

void test("node reach show names a failed bind and its code", async () => {
  const output = answering({
    bind,
    code: "transport_failed",
    method: "node.reach.show",
    revision: "1",
    state: "failed",
  });
  assert.equal(await output.run(["node", "reach", "show"]), 0);
  assert.match(output.stdout.join(""), /State: +failed \(transport_failed\)/u);
});

void test("node reach enable --dry-run previews the bind, warns of the unencrypted transport and keeps the proof out of text", async () => {
  const preview = previewOf({ bind });
  const json = answering(preview);
  assert.equal(
    await json.run([
      "--json",
      "node",
      "reach",
      "enable",
      "100.64.0.7:7788",
      "--command-id",
      "command_reach",
      "--dry-run",
    ]),
    0,
  );
  assert.deepEqual(json.requests, [
    {
      method: "node.reach.preview",
      parameters: { change: { bind }, commandId: "command_reach" },
    },
  ]);
  assert.ok(json.stdout.join("").includes(proof));
  assert.match(json.stdout.join(""), /"transport":"cleartext-http"/u);
  const text = answering(preview);
  assert.equal(
    await text.run([
      "node",
      "reach",
      "enable",
      "100.64.0.7:7788",
      "--command-id",
      "command_reach",
      "--dry-run",
    ]),
    0,
  );
  assert.match(text.stdout.join(""), UNENCRYPTED);
  assert.match(text.stdout.join(""), /listen on 100\.64\.0\.7:7788/u);
  assert.equal(text.stdout.join("").includes(proof), false);
});

void test("node reach enable shows the unencrypted-transport warning before it asks, then confirms the preview it showed", async () => {
  const output = fixture(
    (method) =>
      method === "node.reach.preview"
        ? { ok: true, result: previewOf({ bind }) }
        : { ok: true, result: confirmed },
    { prompt: "y" },
  );
  assert.equal(
    await output.run([
      "node",
      "reach",
      "enable",
      "100.64.0.7:7788",
      "--command-id",
      "command_reach",
    ]),
    0,
  );
  assert.match(output.stderr.join(""), UNENCRYPTED);
  assert.deepEqual(
    output.requests.map(({ method }) => method),
    ["node.reach.preview", "node.reach.confirm"],
  );
  assert.deepEqual(output.requests[1]?.parameters, {
    change: { bind },
    commandId: "command_reach",
    inputDigest: digest,
    proof,
    revision: "0",
    validUntil,
  });
  assert.match(output.stdout.join(""), /Applied: +listening/u);
});

void test("node reach enable --yes previews, warns on stderr, then confirms the digest and proof that preview returned", async () => {
  const warnedAtConfirm: boolean[] = [];
  const output: ReturnType<typeof fixture> = fixture((method) => {
    if (method === "node.reach.preview")
      return { ok: true, result: previewOf({ bind }) };
    warnedAtConfirm.push(UNENCRYPTED.test(output.stderr.join("")));
    return { ok: true, result: confirmed };
  });
  assert.equal(
    await output.run([
      "node",
      "reach",
      "enable",
      "100.64.0.7:7788",
      "--yes",
      "--command-id",
      "command_reach",
    ]),
    0,
  );
  assert.deepEqual(
    output.requests.map(({ method }) => method),
    ["node.reach.preview", "node.reach.confirm"],
  );
  assert.deepEqual(output.requests[1]?.parameters, {
    change: { bind },
    commandId: "command_reach",
    inputDigest: digest,
    proof,
    revision: "0",
    validUntil,
  });
  assert.deepEqual(warnedAtConfirm, [true]);
});

void test("node reach enable refuses a preview of a bind that names no transport and confirms nothing", async () => {
  const { transport: _omitted, ...unnamed } = previewOf({ bind });
  const output = answering(unnamed, { prompt: "y" });
  assert.notEqual(
    await output.run([
      "node",
      "reach",
      "enable",
      "100.64.0.7:7788",
      "--command-id",
      "command_reach",
    ]),
    0,
  );
  assert.deepEqual(
    output.requests.map(({ method }) => method),
    ["node.reach.preview"],
  );
});

void test("node reach enable --confirm-stdin prints the unencrypted-transport warning to stderr before it confirms", async () => {
  const warnedAtConfirm: boolean[] = [];
  const output: ReturnType<typeof fixture> = fixture(
    () => {
      warnedAtConfirm.push(UNENCRYPTED.test(output.stderr.join("")));
      return { ok: true, result: confirmed };
    },
    { input: previewOf({ bind }) },
  );
  assert.equal(
    await output.run(["node", "reach", "enable", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(warnedAtConfirm, [true]);
  assert.match(output.stderr.join(""), /^Warning: unencrypted HTTP/mu);
  assert.equal(UNENCRYPTED.test(output.stdout.join("")), false);
});

void test("node reach enable changes nothing when the person declines", async () => {
  const output = fixture(() => ({ ok: true, result: previewOf({ bind }) }), {
    prompt: "n",
  });
  assert.equal(
    await output.run([
      "node",
      "reach",
      "enable",
      "100.64.0.7:7788",
      "--command-id",
      "command_reach",
    ]),
    1,
  );
  assert.deepEqual(
    output.requests.map(({ method }) => method),
    ["node.reach.preview"],
  );
});

void test("node reach disable previews an empty change without the warning, and --confirm-stdin confirms the piped preview", async () => {
  const dry = answering(previewOf({}));
  assert.equal(
    await dry.run([
      "node",
      "reach",
      "disable",
      "--command-id",
      "command_reach",
      "--dry-run",
    ]),
    0,
  );
  assert.equal(UNENCRYPTED.test(dry.stdout.join("")), false);
  assert.match(dry.stdout.join(""), /stop listening beyond loopback/u);
  const output = answering(
    {
      applied: { state: "off" },
      method: "node.reach.confirm",
      receiptId: "receipt_02",
      replayed: false,
      revision: "1",
    },
    { input: previewOf({}) },
  );
  assert.equal(
    await output.run(["node", "reach", "disable", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(output.requests[0]?.parameters, {
    change: {},
    commandId: "command_reach",
    inputDigest: digest,
    proof,
    revision: "0",
    validUntil,
  });
  assert.equal(output.stderr.join(""), "");
});

void test("--confirm-stdin refuses a preview of another action than its leaf names", async () => {
  const disabling = answering({}, { input: previewOf({}) });
  assert.notEqual(
    await disabling.run(["node", "reach", "enable", "--confirm-stdin"]),
    0,
  );
  assert.match(
    disabling.stderr.join(""),
    /confirm it with 'maia node reach disable/u,
  );
  const enabling = answering({}, { input: previewOf({ bind }) });
  assert.notEqual(
    await enabling.run(["node", "reach", "disable", "--confirm-stdin"]),
    0,
  );
  assert.match(
    enabling.stderr.join(""),
    /confirm it with 'maia node reach enable/u,
  );
  assert.deepEqual([...disabling.requests, ...enabling.requests], []);
});

void test("node reach enable refuses a malformed address before any request", async () => {
  const output = answering({});
  const codes = await Promise.all(
    [
      ["node", "reach", "enable", "--dry-run"],
      ["node", "reach", "enable", "100.64.0.7", "--dry-run"],
      ["node", "reach", "enable", "node-a.example.com:7788", "--dry-run"],
      ["node", "reach", "enable", "100.64.0.7:7788:1", "--dry-run"],
    ].map((argv) => output.run(argv)),
  );
  assert.deepEqual(codes, [64, 64, 64, 64]);
  assert.deepEqual(output.requests, []);
});
