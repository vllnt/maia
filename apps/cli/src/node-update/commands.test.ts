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

const digest = "d".repeat(64);
const proof = "p".repeat(43);
const validUntil = "2026-11-19T10:00:30.000Z";
const preview = {
  commandId: "command_rollback",
  from: "1.4.0",
  inputDigest: digest,
  method: "node.update.rollback.preview",
  node: "node-a",
  proof,
  revision: "7",
  validUntil,
} as const;
const confirmation = {
  commandId: "command_rollback",
  from: "1.4.0",
  inputDigest: digest,
  node: "node-a",
  proof,
  revision: "7",
  validUntil,
} as const;
const confirmed = {
  from: "1.4.0",
  method: "node.update.rollback.confirm",
  node: "node-a",
  receiptId: "receipt_rollback",
  replayed: false,
  revision: "8",
} as const;
const NO_PERSON = /No person can confirm here/u;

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
    methods: () => requests.map(({ method }) => method),
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr,
    stdout,
  };
};

const answering = (result: unknown, options?: Parameters<typeof fixture>[1]) =>
  fixture(() => ({ ok: true, result }), options);

/** A Node that answers a rollback's preview, then its confirmation. */
const rollbackNode = (options?: Parameters<typeof fixture>[1]) =>
  fixture(
    (method) => ({
      ok: true,
      result: method === "node.update.rollback.preview" ? preview : confirmed,
    }),
    options,
  );

const ROLLBACK = ["node", "update", "rollback", "node-a"] as const;
const WITH_ID = ["--command-id", "command_rollback"] as const;

void test("node update show prints the pause, each Node's state and an open repair in full", async () => {
  const output = answering({
    method: "node.update.show",
    nodes: [
      { name: "node-a", reachedAt: validUntil, version: "1.4.0" },
      {
        failed: "1.5.0",
        name: "node-b",
        repair: "database backup is missing",
        rollbackRequested: true,
        version: "1.4.0",
        watching: "1.4.0",
      },
    ],
    paused: true,
    reason: "release freeze",
    revision: "5",
  });
  assert.equal(await output.run(["node", "update", "show"]), 0);
  assert.deepEqual(output.requests, [
    { method: "node.update.show", parameters: {} },
  ]);
  const text = output.stdout.join("");
  assert.match(text, /Updates: +paused/u);
  assert.match(text, /Reason: +release freeze/u);
  assert.match(text, /node-a +1\.4\.0 +-/u);
  assert.match(
    text,
    /node-b +1\.4\.0 +watching 1\.4\.0, rolled back 1\.5\.0, rollback requested, repair open/u,
  );
  assert.match(text, /Repair node-b: database backup is missing/u);
});

void test("node update show reports a Node the updater has no record of", async () => {
  const output = answering({
    method: "node.update.show",
    nodes: [],
    paused: false,
    revision: "0",
  });
  assert.equal(await output.run(["node", "update", "show"]), 0);
  assert.match(output.stdout.join(""), /Updates: +running/u);
  assert.match(output.stdout.join(""), /no record of a Node/u);
  const json = answering({
    method: "node.update.show",
    nodes: [],
    paused: false,
    revision: "0",
  });
  assert.equal(await json.run(["--json", "node", "update", "show"]), 0);
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    ok: true,
    result: {
      command: "node.update.show",
      result: {
        method: "node.update.show",
        nodes: [],
        paused: false,
        revision: "0",
      },
    },
  });
});

void test("node update pause sends its reason and command ID and prints the receipt", async () => {
  const output = answering({
    method: "node.update.pause",
    paused: true,
    reason: "release freeze",
    receiptId: "receipt_pause",
    replayed: false,
    revision: "6",
  });
  assert.equal(
    await output.run([
      "node",
      "update",
      "pause",
      "--reason",
      "release freeze",
      "--command-id",
      "command_pause",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "node.update.pause",
      parameters: { commandId: "command_pause", reason: "release freeze" },
    },
  ]);
  assert.match(output.stdout.join(""), /Updates: +paused/u);
  assert.match(output.stdout.join(""), /Receipt: +receipt_pause/u);
});

void test("node update pause and resume mint a command ID when none is given, and resume prints the receipt", async () => {
  const pause = answering({
    method: "node.update.pause",
    paused: true,
    receiptId: "receipt_pause",
    replayed: false,
    revision: "6",
  });
  assert.equal(await pause.run(["node", "update", "pause"]), 0);
  const resume = answering({
    method: "node.update.resume",
    paused: false,
    receiptId: "receipt_resume",
    replayed: false,
    revision: "7",
  });
  assert.equal(await resume.run(["node", "update", "resume"]), 0);
  [pause, resume].forEach((output) => {
    const [request] = output.requests;
    assert.match(
      String(Reflect.get(new Object(request?.parameters), "commandId")),
      /^[A-Za-z0-9_.:-]+$/u,
    );
  });
  assert.deepEqual(Object.keys(pause.requests[0]?.parameters ?? {}), [
    "commandId",
  ]);
  assert.match(resume.stdout.join(""), /Updates: +running/u);
  assert.match(resume.stdout.join(""), /Receipt: +receipt_resume/u);
});

void test("the update leaves refuse a stray positional and an unknown option before any request", async () => {
  const output = answering({});
  const codes = await Promise.all(
    [
      ["node", "update", "show", "node-a"],
      ["node", "update", "pause", "node-a"],
      ["node", "update", "pause", "--now"],
      ["node", "update", "resume", "--reason", "done"],
      ["node", "update", "rollback", "--dry-run"],
      ["node", "update", "rollback", "node-a", "node-b", "--dry-run"],
      ["node", "update", "rollback", "node-a", "--dry-run", "--yes"],
    ].map((argv) => output.run(argv)),
  );
  codes.forEach((code) => {
    assert.equal(code, 64);
  });
  assert.deepEqual(output.requests, []);
});

void test("node update rollback --dry-run previews, writes nothing and keeps the proof out of text", async () => {
  const json = answering(preview);
  assert.equal(
    await json.run(["--json", ...ROLLBACK, ...WITH_ID, "--dry-run"]),
    0,
  );
  assert.deepEqual(json.requests, [
    {
      method: "node.update.rollback.preview",
      parameters: { commandId: "command_rollback", node: "node-a" },
    },
  ]);
  assert.ok(json.stdout.join("").includes(proof));
  const text = answering(preview);
  assert.equal(await text.run([...ROLLBACK, ...WITH_ID, "--dry-run"]), 0);
  assert.equal(text.stdout.join("").includes(proof), false);
  assert.match(text.stdout.join(""), /roll node-a back from 1\.4\.0/u);
  assert.match(text.stdout.join(""), /restores the database backup/u);
  assert.deepEqual(text.methods(), ["node.update.rollback.preview"]);
});

void test("node update rollback asks first, then confirms the preview it showed", async () => {
  const output = rollbackNode({ prompt: "y" });
  assert.equal(await output.run([...ROLLBACK, ...WITH_ID]), 0);
  assert.deepEqual(output.methods(), [
    "node.update.rollback.preview",
    "node.update.rollback.confirm",
  ]);
  assert.deepEqual(output.requests[1]?.parameters, confirmation);
  assert.match(output.stdout.join(""), /roll node-a back from 1\.4\.0/u);
  assert.match(output.stdout.join(""), /Receipt: +receipt_rollback/u);
  assert.match(output.stdout.join(""), /even while updates are paused/u);
});

void test("node update rollback changes nothing when the person declines", async () => {
  const output = rollbackNode({ prompt: "n" });
  assert.equal(await output.run([...ROLLBACK, ...WITH_ID]), 1);
  assert.deepEqual(output.methods(), ["node.update.rollback.preview"]);
});

void test("node update rollback --yes confirms the digest and proof the preview returned", async () => {
  const output = rollbackNode();
  assert.equal(await output.run([...ROLLBACK, ...WITH_ID, "--yes"]), 0);
  assert.deepEqual(output.methods(), [
    "node.update.rollback.preview",
    "node.update.rollback.confirm",
  ]);
  assert.deepEqual(output.requests[1]?.parameters, confirmation);
});

void test("node update rollback --confirm-stdin confirms the piped preview and previews nothing", async () => {
  const output = answering(confirmed, { input: preview });
  assert.equal(
    await output.run(["node", "update", "rollback", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(output.requests, [
    { method: "node.update.rollback.confirm", parameters: confirmation },
  ]);
});

void test("node update rollback refuses a piped preview of another action", async () => {
  const output = answering(confirmed, {
    input: { method: "node.reach.preview", proof },
  });
  assert.equal(
    await output.run(["node", "update", "rollback", "--confirm-stdin"]),
    64,
  );
  assert.deepEqual(output.requests, []);
});

void test("node update rollback without a confirmation flag and without a person is refused before any request", async () => {
  const output = rollbackNode();
  assert.equal(await output.run([...ROLLBACK, ...WITH_ID]), 64);
  assert.match(output.stderr.join(""), NO_PERSON);
  const json = rollbackNode({ prompt: "y" });
  assert.equal(await json.run(["--json", ...ROLLBACK, ...WITH_ID]), 64);
  assert.match(json.stderr.join(""), NO_PERSON);
  assert.deepEqual([...output.requests, ...json.requests], []);
});

void test("node update rollback reports a Node that refuses the preview or the confirmation", async () => {
  const refusal = {
    error: {
      code: "storage_conflict",
      message: "A repair is open.",
      retryable: false,
    },
    ok: false,
  } as const;
  const refusedPreview = fixture(() => refusal, { prompt: "y" });
  assert.notEqual(await refusedPreview.run([...ROLLBACK, ...WITH_ID]), 0);
  assert.match(refusedPreview.stderr.join(""), /A repair is open\./u);
  assert.deepEqual(refusedPreview.methods(), ["node.update.rollback.preview"]);
  const refusedConfirm = fixture(
    (method) =>
      method === "node.update.rollback.preview"
        ? { ok: true, result: preview }
        : refusal,
    { prompt: "y" },
  );
  assert.notEqual(await refusedConfirm.run([...ROLLBACK, ...WITH_ID]), 0);
  assert.match(refusedConfirm.stderr.join(""), /A repair is open\./u);
  assert.match(refusedConfirm.stderr.join(""), /command_rollback/u);
});
