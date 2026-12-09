import assert from "node:assert/strict";
import { resolve } from "node:path";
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

const digest = `sha256:${"a".repeat(64)}`;
const manifest = {
  counts: { projects: 1, sessions: 2, workspaces: 1 },
  createdAt: "2026-12-08T10:00:00.000Z",
  excluded: ["secret-values"],
  format: "maia.node-snapshot/v1",
  nodeVersion: "0.1.0-canary.240",
  payload: { bytes: 8192, digest },
  schemaVersion: 146,
} as const;

const fixture = (answer: (path: string, method: string) => ScriptedAnswer) => {
  const requests: { readonly method: string; readonly parameters: unknown }[] =
    [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: () => Effect.succeed("{}"),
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
              answer(
                String(
                  Reflect.get(
                    new Object(Reflect.get(new Object(payload), "parameters")),
                    "path",
                  ),
                ),
                String(Reflect.get(new Object(payload), "method")),
              ),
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

const created = (path: string): ScriptedAnswer => ({
  ok: true,
  result: { bytes: 8400, manifest, method: "node.snapshot.create", path },
});

const confirmation = {
  commandId: "command_restore_cli",
  digest,
  inputDigest: "b".repeat(64),
  proof: "p".repeat(43),
  revision: "0",
  validUntil: "2026-12-08T10:05:00.000Z",
};

const previewed = (path: string): ScriptedAnswer => ({
  ok: true,
  result: {
    ...confirmation,
    current: {
      counts: { projects: 1, sessions: 5, workspaces: 1 },
      nodeVersion: "0.1.0-canary.241",
      schemaVersion: 147,
    },
    liveSessions: [],
    manifest,
    method: "node.snapshot.restore.preview",
    migrates: true,
    path,
  },
});

const restored = (path: string, method: string): ScriptedAnswer =>
  method === "node.snapshot.restore.preview"
    ? previewed(path)
    : {
        ok: true,
        result: {
          digest,
          method: "node.snapshot.restore.confirm",
          path,
          receiptId: `receipt_${"c".repeat(32)}`,
          replayed: false,
          secretsToReEnter: [
            { id: "deploy-token", name: "value", scope: "named" },
            { id: "connection_01", name: "gateway-key", scope: "connection" },
          ],
          state: "staged",
        },
      };

/** The command ID the CLI drew for the preview: random, so the tests read it back. */
const commandIdOf = (request: undefined | { readonly parameters: unknown }) =>
  String(Reflect.get(new Object(request?.parameters), "commandId"));

void test("node snapshot create sends an absolute --out path and prints the digest", async () => {
  const output = fixture(created);
  assert.equal(
    await output.run(["node", "snapshot", "create", "--out", "node.snap"]),
    0,
  );
  const path = resolve(process.cwd(), "node.snap");
  assert.deepEqual(output.requests, [
    { method: "node.snapshot.create", parameters: { path } },
  ]);
  const text = output.stdout.join("");
  assert.match(text, new RegExp(`Digest: +${digest}`, "u"));
  assert.match(text, /Rows: +4/u);
  assert.match(text, /Excluded: +secret-values/u);
});

void test("node snapshot create without --out names a new file in the current folder", async () => {
  const output = fixture(created);
  assert.equal(await output.run(["node", "snapshot", "create"]), 0);
  const [request] = output.requests;
  const path = String(Reflect.get(new Object(request?.parameters), "path"));
  assert.match(path, /\/maia-node-snapshot-\d{8}T\d{6}Z\.maia-snapshot$/u);
  assert.ok(path.startsWith(process.cwd()));
});

void test("node snapshot restore --dry-run prints what a restore would replace and --json is lossless", async () => {
  const output = fixture(previewed);
  assert.equal(
    await output.run(["node", "snapshot", "restore", "/b/n.snap", "--dry-run"]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "node.snapshot.restore.preview",
      parameters: {
        commandId: commandIdOf(output.requests[0]),
        path: "/b/n.snap",
      },
    },
  ]);
  const text = output.stdout.join("");
  assert.match(text, /\(verified\)/u);
  assert.match(text, /Live Sessions: +none/u);
  assert.doesNotMatch(text, /Secret/u);
  assert.match(text, /146, migrated to 147 at the next start/u);
  assert.match(text, /sessions +5 +2/u);
  assert.match(text, /Written: +nothing; this is a preview/u);
  const json = fixture(previewed);
  assert.equal(
    await json.run([
      "--json",
      "node",
      "snapshot",
      "restore",
      "/b/n.snap",
      "--dry-run",
    ]),
    0,
  );
  const expected = previewed("/b/n.snap");
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    ok: true,
    result: {
      command: "node.snapshot.restore.preview",
      result: expected.ok ? expected.result : undefined,
    },
  });
});

void test("node snapshot restore <path> --yes previews, then confirms the preview's confirmation", async () => {
  const output = fixture(restored);
  assert.equal(
    await output.run(["node", "snapshot", "restore", "/b/n.snap", "--yes"]),
    0,
  );
  assert.deepEqual(
    output.requests.map(({ method }) => method),
    ["node.snapshot.restore.preview", "node.snapshot.restore.confirm"],
  );
  assert.deepEqual(output.requests[1]?.parameters, {
    ...confirmation,
    path: "/b/n.snap",
  });
  const text = output.stdout.join("");
  assert.match(text, /State: +staged; restart this Node to apply it/u);
  assert.match(text, /store of the profile that took the snapshot/u);
  assert.match(
    text,
    /named\/deploy-token\n {2}no command yet; a named secret is set once\n/u,
  );
  assert.match(
    text,
    /connection\/connection_01\/gateway-key\n {2}maia connection disable connection_01 --expected-revision <revision from 'maia connection show connection_01'>\n {2}maia login gateway --name <new name> --base-url <url> --api-key-stdin\n {2}maia connection grant set <new connection> --project <project-id> --yes\n/u,
  );
  const dry = fixture(restored);
  assert.equal(
    await dry.run(["node", "snapshot", "restore", "/b/n.snap", "--dry-run"]),
    0,
  );
  assert.deepEqual(
    dry.requests.map(({ method }) => method),
    ["node.snapshot.restore.preview"],
  );
});

void test("node snapshot restore --preview <path> still previews for one canary, as --dry-run", async () => {
  const output = fixture(restored);
  assert.equal(
    await output.run(["node", "snapshot", "restore", "--preview", "/b/n.snap"]),
    0,
  );
  assert.deepEqual(
    output.requests.map(({ method }) => method),
    ["node.snapshot.restore.preview"],
  );
  assert.match(output.stdout.join(""), /Written: +nothing; this is a preview/u);
});

void test("node snapshot grammar refuses a missing path, an unconfirmed restore, a command beside --confirm-stdin and an unknown option with exit 64", async () => {
  const cases = [
    ["node", "snapshot", "restore"],
    ["node", "snapshot", "restore", "/b/n.snap"],
    [
      "node",
      "snapshot",
      "restore",
      "--confirm-stdin",
      "--command-id",
      "command_restore_other",
    ],
    ["node", "snapshot", "create", "extra"],
    ["node", "snapshot", "create", "--force"],
    ["node", "snapshot", "create", "--out", ""],
  ] as const;
  const codes = await Promise.all(
    cases.map(async (argv) => {
      const output = fixture(created);
      const code = await output.run(argv);
      assert.deepEqual(output.requests, [], argv.join(" "));
      return code;
    }),
  );
  assert.deepEqual(
    codes,
    cases.map(() => 64),
  );
});

void test("node snapshot restore --dry-run reports a digest mismatch with the Node's message", async () => {
  const message = `The snapshot does not match its digest ${digest}: its payload holds 4096 of the 8192 bytes the manifest names.`;
  const output = fixture(() => ({
    error: { code: "storage_corrupt", message, retryable: false },
    ok: false,
  }));
  const code = await output.run([
    "--json",
    "node",
    "snapshot",
    "restore",
    "/b/n.snap",
    "--dry-run",
  ]);
  assert.notEqual(code, 0);
  const report: unknown = JSON.parse(
    output.stdout.join("") || output.stderr.join(""),
  );
  assert.deepEqual(report, {
    error: { code: "storage_corrupt", message, retryable: false },
    ok: false,
  });
  assert.match(message, new RegExp(digest, "u"));
});
