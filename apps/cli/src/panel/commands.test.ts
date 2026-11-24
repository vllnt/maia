import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { replayStdin } from "../command-line/input/index.js";
import { type CliIo, makeCli } from "../index.js";
import type { CliNodeResult } from "../local-node/index.js";
import {
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const CODE = "k".repeat(43);
const ADDRESS = "http://127.0.0.1:4100/panel/";
const PAGE = `${ADDRESS}#code=${CODE}`;
const OPERATOR = { kind: "create", role: "operator" } as const;
const preview = {
  change: OPERATOR,
  commandId: "command_panel",
  inputDigest: "c".repeat(64),
  method: "node.pairing.preview",
  proof: "q".repeat(43),
  revision: "0",
  validUntil: "2026-11-22T10:00:30.000Z",
} as const;
const minted = {
  code: CODE,
  expiresAt: "2026-11-22T10:10:00.000Z",
  method: "node.pairing.confirm",
  pairingId: "pairing_1",
  receiptId: "receipt_01",
  replayed: false,
  revision: "1",
  role: "operator",
  state: "pending",
} as const;

type Fixture = {
  readonly accepts?: boolean;
  readonly address?: CliNodeResult<string>;
  readonly input?: string;
};

const fixture = (options: Fixture = {}) => {
  const requests: { readonly method: string; readonly parameters: unknown }[] =
    [];
  const opened: string[] = [];
  const output: string[] = [];
  const io: CliIo = {
    cwd: "/home/owner",
    stderr: (text) => output.push(text),
    stdin: replayStdin(options.input ?? "{}"),
    stdout: (text) => output.push(text),
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(
          scriptedTransport((payload) => {
            const method = String(Reflect.get(new Object(payload), "method"));
            return {
              ok: true,
              result: method === "node.pairing.preview" ? preview : minted,
            };
          }, requests),
        ),
      ),
      {
        openBrowser: (url) =>
          Effect.sync(() => {
            opened.push(url);
            return options.accepts ?? true;
          }),
        panelAddress: () =>
          Effect.succeed(options.address ?? { ok: true, value: ADDRESS }),
      },
    ),
  );
  return {
    methods: () => requests.map(({ method }) => method),
    opened,
    output,
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
  };
};

const OPEN = ["panel", "open", "--command-id", "command_panel"];
const occurrences = (text: string) => text.split(CODE).length - 1;

void test("panel open --json pairs an operator after a preview and prints the page instead of opening it", async () => {
  const seen = fixture();
  assert.equal(await seen.run(["--json", ...OPEN, "--yes"]), 0);
  assert.deepEqual(seen.methods(), [
    "node.pairing.preview",
    "node.pairing.confirm",
  ]);
  assert.deepEqual(Reflect.get(new Object(seen.requests[0]), "parameters"), {
    change: OPERATOR,
    commandId: "command_panel",
  });
  assert.deepEqual(seen.opened, []);
  const printed: unknown = JSON.parse(seen.output.join(""));
  assert.deepEqual(Reflect.get(new Object(printed), "result"), {
    command: "panel.open",
    result: {
      expiresAt: minted.expiresAt,
      opened: false,
      pairingId: "pairing_1",
      url: PAGE,
    },
  });
  assert.equal(occurrences(seen.output.join("")), 1);
});

void test("panel open hands the browser the address alone and prints the sign-in page once", async () => {
  const seen = fixture();
  assert.equal(await seen.run([...OPEN, "--yes"]), 0);
  // The opener's argument is readable by every local user: never the code.
  assert.deepEqual(seen.opened, [ADDRESS]);
  assert.equal(seen.opened.filter((url) => url.includes(CODE)).length, 0);
  assert.match(seen.output.join(""), /opened in your browser/u);
  assert.match(
    seen.output.join(""),
    /http:\/\/127\.0\.0\.1:4100\/panel\/#code=/u,
  );
  assert.equal(occurrences(seen.output.join("")), 1);
});

void test("panel open prints the page once when no browser takes it", async () => {
  const seen = fixture({ accepts: false });
  assert.equal(await seen.run([...OPEN, "--yes"]), 0);
  assert.deepEqual(seen.opened, [ADDRESS]);
  assert.match(
    seen.output.join(""),
    /http:\/\/127\.0\.0\.1:4100\/panel\/#code=/u,
  );
  assert.equal(occurrences(seen.output.join("")), 1);
});

void test("panel open mints no code when this machine's Node has no panel address", async () => {
  const seen = fixture({
    address: {
      error: { code: "node_unavailable", message: "No Node.", retryable: true },
      ok: false,
    },
  });
  assert.notEqual(await seen.run([...OPEN, "--yes"]), 0);
  assert.deepEqual(seen.methods(), ["node.pairing.preview"]);
  assert.deepEqual(seen.opened, []);
});

void test("panel open --dry-run previews alone and --confirm-stdin refuses a preview that pairs a reader", async () => {
  const dry = fixture();
  assert.equal(await dry.run([...OPEN, "--dry-run"]), 0);
  assert.deepEqual(dry.methods(), ["node.pairing.preview"]);
  const reader = fixture({
    input: JSON.stringify({
      ...preview,
      change: { kind: "create", role: "reader" },
    }),
  });
  assert.notEqual(await reader.run(["panel", "open", "--confirm-stdin"]), 0);
  assert.deepEqual(reader.methods(), []);
  assert.match(reader.output.join(""), /does not pair an operator/u);
});

void test("panel open refuses --node: the panel serves this machine's loopback alone", async () => {
  const seen = fixture();
  assert.equal(await seen.run(["--node", "vps", ...OPEN, "--yes"]), 64);
  assert.deepEqual(seen.methods(), []);
});

const REMOTE = "https://panel.example.internal";
const REMOTE_PAGE = `${REMOTE}/panel/#code=${CODE}`;

void test("panel open --origin prints the link of that origin, pairs an operator and opens no local browser", async () => {
  const seen = fixture();
  assert.equal(await seen.run([...OPEN, "--origin", `${REMOTE}/`, "--yes"]), 0);
  assert.deepEqual(seen.methods(), [
    "node.pairing.preview",
    "node.pairing.confirm",
  ]);
  assert.deepEqual(Reflect.get(new Object(seen.requests[0]), "parameters"), {
    change: OPERATOR,
    commandId: "command_panel",
  });
  assert.deepEqual(seen.opened, []);
  const text = seen.output.join("");
  assert.match(text, /not opened/u);
  assert.ok(text.includes(REMOTE_PAGE), text);
  assert.equal(occurrences(text), 1);
});

void test("panel open --origin --json keeps the shape of the local command with the remote page", async () => {
  const seen = fixture();
  assert.equal(
    await seen.run(["--json", ...OPEN, "--origin", REMOTE, "--yes"]),
    0,
  );
  assert.deepEqual(seen.opened, []);
  const printed: unknown = JSON.parse(seen.output.join(""));
  assert.deepEqual(Reflect.get(new Object(printed), "result"), {
    command: "panel.open",
    result: {
      expiresAt: minted.expiresAt,
      opened: false,
      pairingId: "pairing_1",
      url: REMOTE_PAGE,
    },
  });
});

void test("panel open --origin needs no panel address from this machine's Node", async () => {
  const seen = fixture({
    address: {
      error: { code: "node_unavailable", message: "No Node.", retryable: true },
      ok: false,
    },
  });
  assert.equal(await seen.run([...OPEN, "--origin", REMOTE, "--yes"]), 0);
  assert.ok(seen.output.join("").includes(REMOTE_PAGE));
});

void test("panel open --origin normalizes the origin to the form a browser sends", async () => {
  const seen = fixture();
  assert.equal(
    await seen.run([
      ...OPEN,
      "--origin",
      "https://Panel.Example.Internal:443/",
      "--yes",
    ]),
    0,
  );
  assert.ok(seen.output.join("").includes(REMOTE_PAGE));
  const port = fixture();
  assert.equal(
    await port.run([...OPEN, "--origin", `${REMOTE}:8443`, "--yes"]),
    0,
  );
  assert.ok(
    port.output.join("").includes(`${REMOTE}:8443/panel/#code=${CODE}`),
  );
});

void test("panel open --origin refuses what is not one https origin before it pairs anything", async () => {
  const values = [
    "http://panel.example.internal",
    "panel.example.internal",
    "garbage",
    "",
    "https://",
    "https://panel.example.internal/panel/",
    "https://panel.example.internal?next=1",
    "https://panel.example.internal#code",
    "https://owner:secret@panel.example.internal",
  ];
  await Promise.all(
    values.map(async (value) => {
      const seen = fixture();
      assert.equal(
        await seen.run([...OPEN, "--origin", value, "--yes"]),
        64,
        JSON.stringify(value),
      );
      assert.deepEqual(seen.methods(), [], JSON.stringify(value));
      assert.deepEqual(seen.opened, [], JSON.stringify(value));
      assert.match(seen.output.join(""), /--origin takes one https origin/u);
      assert.doesNotMatch(seen.output.join(""), /secret|owner/u);
    }),
  );
});

void test("panel open --origin --dry-run previews alone, and --confirm-stdin pairs for the same origin", async () => {
  const dry = fixture();
  assert.equal(await dry.run([...OPEN, "--origin", REMOTE, "--dry-run"]), 0);
  assert.deepEqual(dry.methods(), ["node.pairing.preview"]);
  const piped = fixture({ input: JSON.stringify(preview) });
  assert.equal(
    await piped.run(["panel", "open", "--origin", REMOTE, "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(piped.methods(), ["node.pairing.confirm"]);
  assert.deepEqual(piped.opened, []);
  assert.ok(piped.output.join("").includes(REMOTE_PAGE));
});

void test("panel open without --origin is unchanged: the browser gets the loopback address", async () => {
  const seen = fixture();
  assert.equal(await seen.run([...OPEN, "--yes"]), 0);
  assert.deepEqual(seen.opened, [ADDRESS]);
  assert.doesNotMatch(seen.output.join(""), /example\.internal/u);
});
