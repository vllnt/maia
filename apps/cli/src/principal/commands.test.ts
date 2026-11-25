import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { replayStdin } from "../command-line/input/index.js";
import { type CliIo, makeCli } from "../index.js";
import {
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const digest = "c".repeat(64);
const proof = "q".repeat(43);
const TOKEN = "k".repeat(43);
const validUntil = "2026-11-24T10:00:30.000Z";
const CREATE = { kind: "create", name: "front-desk", role: "reader" } as const;
const REVOKE = { kind: "revoke", principalId: "principal_1" } as const;

const previewOf = (change: typeof CREATE | typeof REVOKE) =>
  ({
    change,
    commandId: "command_bot",
    inputDigest: digest,
    method: "node.principal.preview",
    proof,
    revision: "0",
    validUntil,
  }) as const;
const confirmation = (change: typeof CREATE | typeof REVOKE) => ({
  change,
  commandId: "command_bot",
  inputDigest: digest,
  proof,
  revision: "0",
  validUntil,
});
const added = {
  method: "node.principal.confirm",
  name: "front-desk",
  principalId: "principal_1",
  receiptId: "receipt_01",
  replayed: false,
  revision: "1",
  role: "reader",
  state: "active",
  token: TOKEN,
} as const;
const revoked = {
  method: "node.principal.confirm",
  name: "front-desk",
  principalId: "principal_1",
  receiptId: "receipt_02",
  replayed: false,
  revision: "1",
  role: "reader",
  state: "revoked",
} as const;

type Fixture = { readonly input?: string; readonly prompt?: string };

const fixture = (
  answer: (method: string) => ScriptedAnswer,
  options: Fixture = {},
) => {
  const requests: { readonly method: string; readonly parameters: unknown }[] =
    [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    cwd: "/home/owner",
    ...(options.prompt === undefined
      ? {}
      : { interactive: true, prompt: () => Effect.succeed(options.prompt) }),
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: replayStdin(options.input ?? "{}"),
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

const answering = (result: unknown, options?: Fixture) =>
  fixture(() => ({ ok: true, result }), options);

const methods = (seen: ReturnType<typeof fixture>) =>
  seen.requests.map(({ method }) => method);

const ADD = ["principal", "add", "bot", "front-desk", "--role", "reader"];

void test("principal add bot --dry-run previews the bot, keeps the proof out of text and sends nothing else", async () => {
  const json = answering(previewOf(CREATE));
  assert.equal(
    await json.run([
      "--json",
      ...ADD,
      "--command-id",
      "command_bot",
      "--dry-run",
    ]),
    0,
  );
  assert.deepEqual(json.requests, [
    {
      method: "node.principal.preview",
      parameters: { change: CREATE, commandId: "command_bot" },
    },
  ]);
  assert.ok(json.stdout.join("").includes(proof));
  const text = answering(previewOf(CREATE));
  assert.equal(
    await text.run([...ADD, "--command-id", "command_bot", "--dry-run"]),
    0,
  );
  assert.match(
    text.stdout.join(""),
    /add the bot front-desk with the role reader/u,
  );
  assert.equal(text.stdout.join("").includes(proof), false);
  assert.deepEqual(methods(text), ["node.principal.preview"]);
});

void test("principal add bot shows the token once, to the person who confirmed it, after the preview they saw", async () => {
  const output = fixture(
    (method) =>
      method === "node.principal.preview"
        ? { ok: true, result: previewOf(CREATE) }
        : { ok: true, result: added },
    { prompt: "y" },
  );
  assert.equal(await output.run([...ADD, "--command-id", "command_bot"]), 0);
  assert.deepEqual(methods(output), [
    "node.principal.preview",
    "node.principal.confirm",
  ]);
  assert.deepEqual(output.requests[1]?.parameters, confirmation(CREATE));
  const text = output.stdout.join("");
  assert.equal(text.split(TOKEN).length - 1, 1);
  assert.match(text, /Token: +k{43}/u);
  assert.match(text, /Shown once/u);
  assert.equal(output.stderr.join("").includes(TOKEN), false);
});

void test("principal add bot --json carries the token in the single confirmation result and a replay carries none", async () => {
  const first = answering(added, { input: JSON.stringify(previewOf(CREATE)) });
  assert.equal(
    await first.run(["--json", "principal", "add", "bot", "--confirm-stdin"]),
    0,
  );
  assert.equal(first.stdout.join("").split(TOKEN).length - 1, 1);
  const { token: _token, ...replayed } = { ...added, replayed: true };
  const replay = answering(replayed, {
    input: JSON.stringify(previewOf(CREATE)),
  });
  assert.equal(
    await replay.run(["principal", "add", "bot", "--confirm-stdin"]),
    0,
  );
  assert.equal(replay.stdout.join("").includes(TOKEN), false);
  assert.doesNotMatch(replay.stdout.join(""), /Token:|Shown once/u);
});

void test("principal add bot changes nothing when the person declines", async () => {
  const output = fixture(() => ({ ok: true, result: previewOf(CREATE) }), {
    prompt: "n",
  });
  assert.equal(await output.run([...ADD, "--command-id", "command_bot"]), 1);
  assert.deepEqual(methods(output), ["node.principal.preview"]);
  assert.equal(output.stdout.join(""), "");
});

void test("principal add bot refuses a missing or unknown role and a missing name before any request", async () => {
  const output = answering({});
  const codes = await Promise.all(
    [
      ["principal", "add", "bot", "front-desk", "--dry-run"],
      ["principal", "add", "bot", "front-desk", "--role", "owner", "--dry-run"],
      ["principal", "add", "bot", "--role", "reader", "--dry-run"],
      ["principal", "add", "bot", "a", "b", "--role", "reader", "--dry-run"],
      [
        "principal",
        "add",
        "bot",
        "Front Desk",
        "--role",
        "reader",
        "--dry-run",
      ],
    ].map((argv) => output.run(argv)),
  );
  assert.deepEqual(codes, [64, 64, 64, 64, 64]);
  assert.deepEqual(output.requests, []);
});

void test("--confirm-stdin confirms the piped preview alone: another name, or another change, is refused", async () => {
  const named = answering({}, { input: JSON.stringify(previewOf(CREATE)) });
  assert.equal(
    await named.run([
      "principal",
      "add",
      "bot",
      "other",
      "--role",
      "operator",
      "--confirm-stdin",
    ]),
    64,
  );
  const revoking = answering({}, { input: JSON.stringify(previewOf(REVOKE)) });
  assert.equal(
    await revoking.run(["principal", "add", "bot", "--confirm-stdin"]),
    64,
  );
  assert.match(
    revoking.stderr.join(""),
    /confirm it with 'maia principal revoke --confirm-stdin'/u,
  );
  const adding = answering({}, { input: JSON.stringify(previewOf(CREATE)) });
  assert.equal(
    await adding.run(["principal", "revoke", "--confirm-stdin"]),
    64,
  );
  assert.match(
    adding.stderr.join(""),
    /confirm it with 'maia principal add bot --confirm-stdin'/u,
  );
  assert.deepEqual(
    [...named.requests, ...revoking.requests, ...adding.requests],
    [],
  );
});

void test("principal list shows each principal and never a token", async () => {
  const listed = {
    method: "node.principal.show",
    principals: [
      {
        createdAt: "2026-11-24T10:00:00.000Z",
        kind: "bot",
        name: "front-desk",
        principalId: "principal_1",
        role: "reader",
        state: "active",
      },
      {
        createdAt: "2026-11-24T10:01:00.000Z",
        kind: "bot",
        name: "back-office",
        principalId: "principal_2",
        revokedAt: "2026-11-24T11:00:00.000Z",
        role: "operator",
        state: "revoked",
      },
    ],
  } as const;
  const output = answering(listed);
  assert.equal(await output.run(["principal", "list"]), 0);
  assert.deepEqual(output.requests, [
    { method: "node.principal.show", parameters: {} },
  ]);
  const text = output.stdout.join("");
  assert.match(text, /PRINCIPAL +NAME +ROLE +STATE +CREATED/u);
  assert.match(text, /principal_1 +front-desk +reader +active/u);
  assert.match(text, /principal_2 +back-office +operator +revoked/u);
  const empty = answering({ method: "node.principal.show", principals: [] });
  assert.equal(await empty.run(["principal", "list"]), 0);
  assert.equal(empty.stdout.join(""), "No principals.\n");
});

void test("principal revoke previews the exact principal, then confirms it with a receipt", async () => {
  const output = fixture(
    (method) =>
      method === "node.principal.preview"
        ? { ok: true, result: previewOf(REVOKE) }
        : { ok: true, result: revoked },
    { prompt: "y" },
  );
  assert.equal(
    await output.run([
      "principal",
      "revoke",
      "principal_1",
      "--command-id",
      "command_bot",
    ]),
    0,
  );
  assert.deepEqual(output.requests[0]?.parameters, {
    change: REVOKE,
    commandId: "command_bot",
  });
  assert.deepEqual(output.requests[1]?.parameters, confirmation(REVOKE));
  assert.match(output.stdout.join(""), /State: +revoked/u);
  assert.match(output.stdout.join(""), /Receipt: +receipt_02/u);
  assert.equal(output.stdout.join("").includes("Token"), false);
});

void test("principal revoke refuses a missing ID, a second ID and a role before any request", async () => {
  const output = answering({});
  const codes = await Promise.all(
    [
      ["principal", "revoke", "--dry-run"],
      ["principal", "revoke", "principal_1", "principal_2", "--dry-run"],
      ["principal", "revoke", "principal_1", "--role", "reader", "--dry-run"],
    ].map((argv) => output.run(argv)),
  );
  assert.deepEqual(codes, [64, 64, 64]);
  assert.deepEqual(output.requests, []);
});
