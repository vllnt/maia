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

const at = "2026-11-03T12:00:00.000Z";
const hookId = `hook_${"a".repeat(32)}`;
const deliveryId = `delivery_${"b".repeat(32)}`;
const digest = `sha256:${"c".repeat(64)}`;
const proof = "q".repeat(43);
const spec = {
  allowPrivate: false,
  events: ["session.blocked", "session.ended"],
  filters: [{ key: "label.team", value: "core" }],
  secretEnv: "MAIA_WEBHOOK_SECRET_HOOK",
  url: "https://hooks.example.com/maia",
} as const;
const record = {
  actorId: "actor_local_user",
  createdAt: at,
  droppedParked: 0,
  gapResets: 0,
  id: hookId,
  revision: "1",
  schemaVersion: "maia.webhook/v1",
  spec,
  state: "active",
  updatedAt: at,
} as const;
const added = { kind: "add", spec } as const;
const removing = {
  expectedRevision: "1",
  kind: "remove",
  webhookId: hookId,
} as const;
const redelivering = {
  deliveryId,
  expectedRevision: "1",
  kind: "redeliver",
} as const;
const previewOf = (change: typeof added | typeof removing) =>
  ({
    actorId: "actor_local_user",
    change,
    commandId: "command_hook",
    inputDigest: digest,
    proof,
    ...(change.kind === "add" ? {} : { current: record, deletesDeliveries: 3 }),
    expiresAt: "2026-11-03T12:00:30.000Z",
    issuedAt: at,
    method: "webhooks.change.preview",
    webhookId: hookId,
  }) as const;
const addFlags = [
  "--url",
  "https://hooks.example.com/maia",
  "--secret-env",
  "MAIA_WEBHOOK_SECRET_HOOK",
  "--event",
  "session.blocked",
  "--event",
  "session.ended",
  "--label",
  "team=core",
  "--command-id",
  "command_hook",
] as const;

/** The valid add flags with one option's value replaced. */
const replacing = (flag: string, value: string): string[] => {
  const at = addFlags.indexOf(flag as (typeof addFlags)[number]);
  return [...addFlags.slice(0, at + 1), value, ...addFlags.slice(at + 2)];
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

void test("webhooks list prints one line per webhook and never a secret", async () => {
  const output = answering({ items: [record], method: "webhooks.list" });
  assert.equal(await output.run(["webhooks", "list", "--limit", "5"]), 0);
  assert.deepEqual(output.requests, [
    { method: "webhooks.list", parameters: { limit: 5 } },
  ]);
  assert.match(
    output.stdout.join(""),
    new RegExp(
      `${hookId} +active +1 +https://hooks.example.com/maia +session.blocked,session.ended`,
      "u",
    ),
  );
});

void test("webhooks deliveries --failed reads one webhook's parked deliveries", async () => {
  const delivery = {
    attempts: 10,
    createdAt: at,
    errorClass: "http_5xx",
    eventId: "event_01",
    id: deliveryId,
    kind: "session.ended",
    state: "dead",
    updatedAt: at,
    webhookId: hookId,
  };
  const output = answering({
    items: [delivery],
    method: "webhooks.deliveries",
  });
  assert.equal(
    await output.run([
      "webhooks",
      "deliveries",
      "--webhook",
      hookId,
      "--failed",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "webhooks.deliveries",
      parameters: { failedOnly: true, limit: 20, webhookId: hookId },
    },
  ]);
  assert.match(output.stdout.join(""), /dead +session.ended +attempts=10/u);
});

void test("webhooks add --dry-run sends the whole spec to the preview and keeps the proof out of text", async () => {
  const preview = previewOf(added);
  const json = answering(preview);
  assert.equal(
    await json.run(["--json", "webhooks", "add", "--dry-run", ...addFlags]),
    0,
  );
  assert.deepEqual(json.requests, [
    {
      method: "webhooks.change.preview",
      parameters: { change: added, commandId: "command_hook" },
    },
  ]);
  const text = answering(preview);
  assert.equal(
    await text.run(["webhooks", "add", "--dry-run", ...addFlags]),
    0,
  );
  assert.match(text.stdout.join(""), /url=https:\/\/hooks.example.com\/maia/u);
  assert.equal(text.stdout.join("").includes(proof), false);
});

void test("webhooks remove --dry-run names the deliveries it deletes", async () => {
  const output = answering(previewOf(removing));
  assert.equal(
    await output.run([
      "webhooks",
      "remove",
      hookId,
      "--expected-revision",
      "1",
      "--command-id",
      "command_hook",
      "--dry-run",
    ]),
    0,
  );
  assert.match(output.stdout.join(""), /deletes=3 deliveries/u);
});

const removed = {
  actorId: "actor_local_user",
  commandId: "command_hook",
  delivery: "new",
  inputDigest: digest,
  kind: "remove",
  method: "webhooks.change.confirm",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "2",
    commandId: "command_hook",
    createdAt: at,
    eventCursor: "3",
    method: "webhooks.change.confirm",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: hookId, type: "webhook" },
    updatedAt: at,
  },
  webhook: { ...record, revision: "2", state: "removed" },
};

void test("webhooks remove --confirm-stdin confirms the piped preview exactly", async () => {
  const output = answering(removed, previewOf(removing));
  assert.equal(await output.run(["webhooks", "remove", "--confirm-stdin"]), 0);
  assert.deepEqual(output.requests, [
    {
      method: "webhooks.change.confirm",
      parameters: {
        change: removing,
        commandId: "command_hook",
        inputDigest: digest,
        proof,
      },
    },
  ]);
  assert.equal(
    output.stdout.join(""),
    `${hookId}\tremoved\t2\treceipt_01\tnew\n`,
  );
});

void test("webhooks remove --yes previews, then confirms the exact preview", async () => {
  const output = fixture((payload) => ({
    ok: true,
    result:
      Reflect.get(new Object(payload), "method") === "webhooks.change.preview"
        ? previewOf(removing)
        : removed,
  }));
  assert.equal(
    await output.run([
      "webhooks",
      "remove",
      hookId,
      "--expected-revision",
      "1",
      "--command-id",
      "command_hook",
      "--yes",
    ]),
    0,
  );
  assert.deepEqual(
    output.requests.map((request): unknown =>
      Reflect.get(new Object(request), "method"),
    ),
    ["webhooks.change.preview", "webhooks.change.confirm"],
  );
  assert.deepEqual(Reflect.get(new Object(output.requests[1]), "parameters"), {
    change: removing,
    commandId: "command_hook",
    inputDigest: digest,
    proof,
  });
});

void test("--confirm-stdin refuses a preview of another action than its leaf names", async () => {
  const output = answering({}, previewOf(removing));
  assert.notEqual(await output.run(["webhooks", "test", "--confirm-stdin"]), 0);
  assert.match(
    output.stderr.join(""),
    /confirm it with 'maia webhooks remove/u,
  );
  assert.deepEqual(output.requests, []);
});

const redeliveryPreview = {
  actorId: "actor_local_user",
  change: redelivering,
  commandId: "command_hook",
  current: record,
  expiresAt: "2026-11-03T12:00:30.000Z",
  inputDigest: digest,
  issuedAt: at,
  method: "webhooks.change.preview",
  proof,
  webhookId: hookId,
} as const;
/** A confirmed redelivery moves its webhook to the next revision, as the SDK checks. */
const redelivered = {
  ...removed,
  deliveryId,
  kind: "redeliver",
  webhook: { ...record, revision: "2" },
};
const redeliver = [
  "webhooks",
  "redeliver",
  deliveryId,
  "--expected-revision",
  "1",
  "--command-id",
  "command_hook",
] as const;

void test("webhooks redeliver sends the delivery and revision to the preview", async () => {
  const output = answering(redeliveryPreview);
  assert.equal(await output.run([...redeliver, "--dry-run"]), 0);
  assert.deepEqual(output.requests, [
    {
      method: "webhooks.change.preview",
      parameters: { change: redelivering, commandId: "command_hook" },
    },
  ]);
});

void test("webhooks redeliver --yes previews, then confirms the redelivery with the preview's digest", async () => {
  const output = fixture((payload) => ({
    ok: true,
    result:
      Reflect.get(new Object(payload), "method") === "webhooks.change.preview"
        ? redeliveryPreview
        : redelivered,
  }));
  assert.equal(
    await output.run([...redeliver, "--yes"]),
    0,
    output.stderr.join(""),
  );
  assert.deepEqual(output.requests, [
    {
      method: "webhooks.change.preview",
      parameters: { change: redelivering, commandId: "command_hook" },
    },
    {
      method: "webhooks.change.confirm",
      parameters: {
        change: redelivering,
        commandId: "command_hook",
        inputDigest: digest,
        proof,
      },
    },
  ]);
});

void test("webhooks add refuses an invalid spec before any request", async () => {
  const output = answering({});
  const codes = await Promise.all(
    [
      ["--url", "ftp://x.example.com"],
      ["--secret-env", "lower"],
      ["--event", "node.exploded"],
      ["--label", "novalue"],
    ].map(([flag, value]) =>
      output.run([
        "webhooks",
        "add",
        "--dry-run",
        ...replacing(flag ?? "", value ?? ""),
      ]),
    ),
  );
  assert.deepEqual(codes, [64, 64, 64, 64]);
  assert.deepEqual(output.requests, []);
});

void test("webhooks add refuses a variable outside the signing prefix before any request, and names the prefix (WEBHOOK-SECRETENV)", async () => {
  const output = answering({});
  const names = ["PATH", "HOOK_SECRET", "MAIA_HOOK_SECRET"];
  const codes = await Promise.all(
    names.map((name) =>
      output.run([
        "webhooks",
        "add",
        "--dry-run",
        ...replacing("--secret-env", name),
      ]),
    ),
  );
  assert.deepEqual(codes, [64, 64, 64]);
  assert.deepEqual(output.requests, []);
  assert.equal(
    output.stderr.join("").split("MAIA_WEBHOOK_SECRET_ then 1 to 43 of").length,
    names.length + 1,
  );
});
