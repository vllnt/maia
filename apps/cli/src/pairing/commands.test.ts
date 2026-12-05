import assert from "node:assert/strict";
import { resolve } from "node:path";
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

import type { PairingCliDependencies } from "./client.js";

const digest = "c".repeat(64);
const proof = "q".repeat(43);
const CODE = "k".repeat(43);
const validUntil = "2026-11-19T10:00:30.000Z";
const expiresAt = "2026-11-19T10:10:00.000Z";
const CREATE = { kind: "create", role: "reader" } as const;
const REVOKE = { kind: "revoke", pairingId: "pairing_1" } as const;

const previewOf = (change: typeof CREATE | typeof REVOKE) =>
  ({
    change,
    commandId: "command_pair",
    inputDigest: digest,
    method: "node.pairing.preview",
    proof,
    revision: "0",
    validUntil,
  }) as const;
const confirmation = (change: typeof CREATE | typeof REVOKE) => ({
  change,
  commandId: "command_pair",
  inputDigest: digest,
  proof,
  revision: "0",
  validUntil,
});
const minted = {
  code: CODE,
  expiresAt,
  method: "node.pairing.confirm",
  pairingId: "pairing_1",
  receiptId: "receipt_01",
  replayed: false,
  revision: "1",
  role: "reader",
  state: "pending",
} as const;
const revoked = {
  method: "node.pairing.confirm",
  pairingId: "pairing_1",
  receiptId: "receipt_02",
  replayed: false,
  revision: "1",
  role: "reader",
  state: "revoked",
} as const;

type PairingRedeem = PairingCliDependencies["redeemPairing"];

type Fixture = {
  readonly input?: string;
  readonly prompt?: string;
  readonly redeem?: PairingRedeem;
};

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
      options.redeem === undefined ? {} : { redeemPairing: options.redeem },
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

void test("node pair --dry-run previews the role, keeps the proof out of text and sends nothing else", async () => {
  const json = answering(previewOf(CREATE));
  assert.equal(
    await json.run([
      "--json",
      "node",
      "pair",
      "--role",
      "reader",
      "--command-id",
      "command_pair",
      "--dry-run",
    ]),
    0,
  );
  assert.deepEqual(json.requests, [
    {
      method: "node.pairing.preview",
      parameters: { change: CREATE, commandId: "command_pair" },
    },
  ]);
  assert.ok(json.stdout.join("").includes(proof));
  const text = answering(previewOf(CREATE));
  assert.equal(
    await text.run([
      "node",
      "pair",
      "--role",
      "reader",
      "--command-id",
      "command_pair",
      "--dry-run",
    ]),
    0,
  );
  assert.match(text.stdout.join(""), /pairs one client as reader/u);
  assert.equal(text.stdout.join("").includes(proof), false);
  assert.deepEqual(methods(text), ["node.pairing.preview"]);
});

void test("node pair shows the code once, to the person who confirmed it, after the preview they saw", async () => {
  const output = fixture(
    (method) =>
      method === "node.pairing.preview"
        ? { ok: true, result: previewOf(CREATE) }
        : { ok: true, result: minted },
    { prompt: "y" },
  );
  assert.equal(
    await output.run([
      "node",
      "pair",
      "--role",
      "reader",
      "--command-id",
      "command_pair",
    ]),
    0,
  );
  assert.deepEqual(methods(output), [
    "node.pairing.preview",
    "node.pairing.confirm",
  ]);
  assert.deepEqual(output.requests[1]?.parameters, confirmation(CREATE));
  const text = output.stdout.join("");
  assert.equal(text.split(CODE).length - 1, 1);
  assert.match(text, /Code: +k{43}/u);
  assert.match(text, /Shown once/u);
  assert.equal(output.stderr.join("").includes(CODE), false);
});

void test("node pair --json carries the code in the single confirmation result and a replay carries none", async () => {
  const first = answering(minted, { input: JSON.stringify(previewOf(CREATE)) });
  assert.equal(
    await first.run(["--json", "node", "pair", "--confirm-stdin"]),
    0,
  );
  assert.equal(first.stdout.join("").split(CODE).length - 1, 1);
  const { code: _code, ...replayed } = { ...minted, replayed: true };
  const replay = answering(replayed, {
    input: JSON.stringify(previewOf(CREATE)),
  });
  assert.equal(await replay.run(["node", "pair", "--confirm-stdin"]), 0);
  assert.equal(replay.stdout.join("").includes(CODE), false);
  assert.doesNotMatch(replay.stdout.join(""), /Code:|Shown once/u);
});

void test("node pair changes nothing when the person declines", async () => {
  const output = fixture(() => ({ ok: true, result: previewOf(CREATE) }), {
    prompt: "n",
  });
  assert.equal(
    await output.run([
      "node",
      "pair",
      "--role",
      "reader",
      "--command-id",
      "command_pair",
    ]),
    1,
  );
  assert.deepEqual(methods(output), ["node.pairing.preview"]);
  assert.equal(output.stdout.join(""), "");
});

void test("node pair refuses a missing or unknown role before any request", async () => {
  const output = answering({});
  const codes = await Promise.all(
    [
      ["node", "pair", "--dry-run"],
      ["node", "pair", "--role", "owner", "--dry-run"],
      ["node", "pair", "reader", "--dry-run"],
      ["node", "pair", "--role", "reader"],
    ].map((argv) => output.run(argv)),
  );
  assert.deepEqual(codes, [64, 64, 64, 64]);
  assert.deepEqual(output.requests, []);
});

void test("--confirm-stdin confirms the piped preview alone: another role, or another change, is refused", async () => {
  const named = answering({}, { input: JSON.stringify(previewOf(CREATE)) });
  assert.equal(
    await named.run(["node", "pair", "--role", "operator", "--confirm-stdin"]),
    64,
  );
  assert.match(named.stderr.join(""), /carries the role/u);
  const revoking = answering({}, { input: JSON.stringify(previewOf(REVOKE)) });
  assert.equal(await revoking.run(["node", "pair", "--confirm-stdin"]), 64);
  assert.match(
    revoking.stderr.join(""),
    /confirm it with 'maia node pair revoke --confirm-stdin'/u,
  );
  const minting = answering({}, { input: JSON.stringify(previewOf(CREATE)) });
  assert.equal(
    await minting.run(["node", "pair", "revoke", "--confirm-stdin"]),
    64,
  );
  assert.match(
    minting.stderr.join(""),
    /confirm it with 'maia node pair --confirm-stdin'/u,
  );
  assert.deepEqual(
    [...named.requests, ...revoking.requests, ...minting.requests],
    [],
  );
});

void test("node pair list shows each pairing and never a code or a credential", async () => {
  const listed = {
    method: "node.pairing.show",
    pairings: [
      {
        clientId: "laptop",
        createdAt: "2026-11-19T10:00:00.000Z",
        expiresAt: "2027-02-17T10:00:00.000Z",
        pairingId: "pairing_1",
        role: "reader",
        state: "active",
      },
      {
        createdAt: "2026-11-19T10:01:00.000Z",
        expiresAt,
        pairingId: "pairing_2",
        role: "operator",
        state: "pending",
      },
    ],
  } as const;
  const output = answering(listed);
  assert.equal(await output.run(["node", "pair", "list"]), 0);
  assert.deepEqual(output.requests, [
    { method: "node.pairing.show", parameters: {} },
  ]);
  const text = output.stdout.join("");
  assert.match(text, /PAIRING +ROLE +STATE +CLIENT +EXPIRES/u);
  assert.match(text, /pairing_1 +reader +active +laptop/u);
  assert.match(text, /pairing_2 +operator +pending +-/u);
  const empty = answering({ method: "node.pairing.show", pairings: [] });
  assert.equal(await empty.run(["node", "pair", "list"]), 0);
  assert.equal(empty.stdout.join(""), "No pairings.\n");
});

void test("node pair revoke previews the exact pairing, then confirms it with a receipt", async () => {
  const output = fixture(
    (method) =>
      method === "node.pairing.preview"
        ? { ok: true, result: previewOf(REVOKE) }
        : { ok: true, result: revoked },
    { prompt: "y" },
  );
  assert.equal(
    await output.run([
      "node",
      "pair",
      "revoke",
      "pairing_1",
      "--command-id",
      "command_pair",
    ]),
    0,
  );
  assert.deepEqual(output.requests[0]?.parameters, {
    change: REVOKE,
    commandId: "command_pair",
  });
  assert.deepEqual(output.requests[1]?.parameters, confirmation(REVOKE));
  assert.match(output.stdout.join(""), /State: +revoked/u);
  assert.match(output.stdout.join(""), /Receipt: +receipt_02/u);
  assert.equal(output.stdout.join("").includes("Code:"), false);
});

void test("node pair revoke names no pairing: nothing is sent", async () => {
  const output = answering({});
  assert.equal(await output.run(["node", "pair", "revoke", "--dry-run"]), 64);
  assert.deepEqual(output.requests, []);
});

void test("a refused confirmation prints the Node's reason and no code", async () => {
  const output = fixture(
    (method) =>
      method === "node.pairing.preview"
        ? { ok: true, result: previewOf(CREATE) }
        : {
            error: {
              code: "storage_conflict",
              message: "The pairings changed; preview again.",
              retryable: false,
            },
            ok: false,
          },
    { prompt: "y" },
  );
  assert.notEqual(
    await output.run([
      "node",
      "pair",
      "--role",
      "reader",
      "--command-id",
      "command_pair",
    ]),
    0,
  );
  assert.match(output.stderr.join(""), /pairings changed/u);
  assert.equal(output.stdout.join("").includes(CODE), false);
});

const REDEEM = [
  "node",
  "pair",
  "redeem",
  "http://100.64.0.7:7788",
  "--client",
  "laptop",
  "--credential-file",
  "maia.credential",
  "--code-stdin",
  "--command-id",
  "command_use",
] as const;
const saved = {
  clientId: "laptop",
  expiresAt: "2027-02-17T10:00:00.000Z",
  method: "node.pairing.redeem",
  pairingId: "pairing_1",
  receiptId: "receipt_03",
  replayed: false,
  role: "reader",
} as const;

const redeeming = (
  result: Effect.Success<ReturnType<PairingRedeem>>,
  input = `${CODE}\n`,
) => {
  const calls: unknown[] = [];
  const output = fixture(() => ({ error: {}, ok: false }), {
    input,
    redeem: (options) => {
      calls.push(options);
      return Effect.succeed(result);
    },
  });
  return { calls, output };
};
void test("node pair redeem reads the code from standard input, writes the credential to the resolved file and prints neither", async () => {
  const { calls, output } = redeeming({ ok: true, value: saved });
  assert.equal(await output.run(REDEEM), 0);
  assert.deepEqual(calls, [
    {
      clientId: "laptop",
      code: CODE,
      commandId: "command_use",
      credentialPath: resolve("/home/owner", "maia.credential"),
      origin: "http://100.64.0.7:7788",
    },
  ]);
  assert.deepEqual(
    REDEEM.filter((token) => token.includes(CODE)),
    [],
  );
  const text = output.stdout.join("");
  assert.match(text, /Paired: +laptop/u);
  assert.match(text, /Role: +reader/u);
  assert.match(text, /Credential file: +\/home\/owner\/maia\.credential/u);
  assert.equal(text.includes(CODE), false);
  assert.equal(output.stderr.join(""), "");
  assert.deepEqual(output.requests, []);
});

void test("node pair redeem --json names the file and still never the credential", async () => {
  const { output } = redeeming({ ok: true, value: saved });
  assert.equal(await output.run(["--json", ...REDEEM]), 0);
  const line = JSON.parse(output.stdout.join("").trim()) as {
    result: { result: Record<string, unknown> };
  };
  assert.equal(
    line.result.result.credentialFile,
    "/home/owner/maia.credential",
  );
  assert.equal("credential" in line.result.result, false);
  assert.equal(output.stdout.join("").includes(CODE), false);
});

void test("node pair redeem reports a refused code with the Node's reason and nothing else", async () => {
  const { output } = redeeming({
    error: {
      code: "authentication_failed",
      message: "The pairing code was used already.",
      retryable: false,
    },
    ok: false,
  });
  assert.equal(await output.run(REDEEM), 77);
  assert.match(output.stderr.join(""), /The pairing code was used already\./u);
  assert.equal(output.stdout.join(""), "");
  assert.equal(output.stderr.join("").includes(CODE), false);
});

void test("node pair redeem refuses missing arguments and an oversized input before any redemption", async () => {
  const { calls, output } = redeeming({ ok: true, value: saved });
  const withoutOption = (name: string) => {
    const at = REDEEM.indexOf(name as (typeof REDEEM)[number]);
    return REDEEM.filter((_token, index) => index !== at && index !== at + 1);
  };
  const codes = await Promise.all([
    output.run(REDEEM.filter((token) => token !== "--code-stdin")),
    output.run(withoutOption("--client")),
    output.run(withoutOption("--credential-file")),
    output.run(REDEEM.slice(0, 3)),
  ]);
  assert.deepEqual(codes, [64, 64, 64, 64]);
  const long = redeeming({ ok: true, value: saved }, "x".repeat(300));
  assert.equal(await long.output.run(REDEEM), 64);
  assert.match(
    long.output.stderr.join(""),
    /exceeds the bounded pairing code limit/u,
  );
  assert.deepEqual([...calls, ...long.calls], []);
});

void test("node pair redeem refuses --node and takes no Node of its own", async () => {
  const { calls, output } = redeeming({ ok: true, value: saved });
  assert.equal(await output.run(["--node", "probe-node", ...REDEEM]), 64);
  assert.deepEqual(calls, []);
});

void test("node pair redeem --name refuses the name of a Node registered over SSH before the code reaches any Node", async () => {
  const at = "2026-12-05T00:00:00.000Z";
  const registered = {
    createdAt: at,
    executors: [],
    host: "ubuntu@studio.example.com",
    launcherPath: "/home/u/.maia/profiles/default/bridge",
    maiaVersion: "0.1.0-nightly.20261023.1",
    name: "studio",
    profile: "default",
    releaseId: "0.1.0-nightly.20261023.1-abcdefabcdef",
    revision: "1",
    root: "/home/u/.maia",
    schemaVersion: "maia.remote-node/v1",
    state: "ready",
    unitName: "maia-node-default.service",
    updatedAt: at,
  };
  const seen = answering(
    { method: "node.remote.list", nodes: [registered] },
    { input: "c".repeat(43) },
  );
  const code = await seen.run([
    "node",
    "pair",
    "redeem",
    "http://192.0.2.10:4100",
    "--client",
    "laptop",
    "--name",
    "studio",
    "--code-stdin",
  ]);
  assert.equal(code, 64);
  assert.match(seen.stderr.join(""), /maia node remove studio/u);
  assert.deepEqual(methods(seen), ["node.remote.list"]);
});
