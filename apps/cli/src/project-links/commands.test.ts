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

const at = "2026-12-07T12:00:00.000Z";
const digest = `sha256:${"c".repeat(64)}`;
const proof = "q".repeat(43);
const linkId = `link_${"a".repeat(32)}`;
const scope = {
  containerId: "container_main",
  projectId: "project_0123456789abcdef",
} as const;
const scopeFlags = [
  "--project",
  scope.projectId,
  "--container",
  scope.containerId,
];
const folder = {
  kind: "folder",
  label: "Assets",
  path: "/srv/assets",
} as const;
const record = {
  ...scope,
  actorId: "actor_local_user",
  createdAt: at,
  linkId,
  revision: "1",
  schemaVersion: "maia.project-link/v1",
  state: "active",
  target: folder,
  updatedAt: at,
} as const;
const linking = {
  kind: "link",
  target: { host: "github.com", kind: "repo", repository: "example-org/app" },
} as const;
const unlinking = { expectedRevision: "1", kind: "unlink", linkId } as const;
const previewOf = (change: typeof linking | typeof unlinking) => ({
  ...scope,
  actorId: "actor_local_user",
  change,
  commandId: "command_link",
  ...(change.kind === "link" ? {} : { current: record }),
  expiresAt: "2026-12-07T12:00:30.000Z",
  inputDigest: digest,
  issuedAt: at,
  method: "project.links.change.preview",
  proof,
});
const unlinked = {
  actorId: "actor_local_user",
  commandId: "command_link",
  delivery: "new",
  inputDigest: digest,
  kind: "unlink",
  link: { ...record, revision: "2", state: "removed" },
  method: "project.links.change.confirm",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "2",
    commandId: "command_link",
    createdAt: at,
    eventCursor: "3",
    method: "project.links.change.confirm",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: linkId, type: "project_link" },
    updatedAt: at,
  },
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

void test("project links prints one line per link on this Node", async () => {
  const output = answering({
    ...scope,
    items: [record],
    method: "project.links.list",
  });
  assert.equal(
    await output.run(["project", "links", "list", ...scopeFlags]),
    0,
  );
  assert.deepEqual(output.requests, [
    { method: "project.links.list", parameters: scope },
  ]);
  assert.match(
    output.stdout.join(""),
    new RegExp(`${linkId} +1 +folder +/srv/assets +Assets`, "u"),
  );
});

void test("project link --repo --dry-run previews a repository link, and keeps the proof out of text", async () => {
  const flags = [
    ...scopeFlags,
    "--repo",
    "github.com/example-org/app",
    "--command-id",
    "command_link",
    "--dry-run",
  ];
  const json = answering(previewOf(linking));
  assert.equal(await json.run(["--json", "project", "link", ...flags]), 0);
  assert.deepEqual(json.requests, [
    {
      method: "project.links.change.preview",
      parameters: { ...scope, change: linking, commandId: "command_link" },
    },
  ]);
  const text = answering(previewOf(linking));
  assert.equal(await text.run(["project", "link", ...flags]), 0);
  assert.match(text.stdout.join(""), /repo=github\.com\/example-org\/app/u);
  assert.equal(text.stdout.join("").includes(proof), false);
});

void test("project link refuses a missing scope, both or neither target, and a relative folder, before any request", async () => {
  const refusals = [
    ["--repo", "github.com/example-org/app", "--dry-run"],
    [...scopeFlags, "--dry-run"],
    [
      ...scopeFlags,
      "--repo",
      "github.com/example-org/app",
      "--folder",
      "/srv/assets",
      "--dry-run",
    ],
    [...scopeFlags, "--folder", "srv/assets", "--dry-run"],
    [...scopeFlags, "--folder", "/", "--dry-run"],
    [...scopeFlags, "--repo", "github.com", "--dry-run"],
    [
      ...scopeFlags,
      "--repo",
      "github.com/example-org/app",
      "--label",
      "x",
      "--dry-run",
    ],
    [
      "--project",
      "all",
      "--container",
      "container_main",
      "--folder",
      "/srv",
      "--dry-run",
    ],
  ];
  await Promise.all(
    refusals.map(async (flags) => {
      const output = answering({});
      assert.notEqual(
        await output.run(["project", "link", ...flags]),
        0,
        flags.join(" "),
      );
      assert.deepEqual(output.requests, [], flags.join(" "));
    }),
  );
});

void test("project unlink --yes previews, then confirms the exact preview and prints the receipt", async () => {
  const output = fixture((payload) => ({
    ok: true,
    result:
      Reflect.get(new Object(payload), "method") ===
      "project.links.change.preview"
        ? previewOf(unlinking)
        : unlinked,
  }));
  assert.equal(
    await output.run([
      "project",
      "unlink",
      linkId,
      ...scopeFlags,
      "--expected-revision",
      "1",
      "--command-id",
      "command_link",
      "--yes",
    ]),
    0,
  );
  assert.deepEqual(Reflect.get(new Object(output.requests[1]), "parameters"), {
    ...scope,
    change: unlinking,
    commandId: "command_link",
    inputDigest: digest,
    proof,
  });
  assert.equal(
    output.stdout.join(""),
    `${linkId}\tremoved\t2\treceipt_01\tnew\n`,
  );
});

void test("project unlink --confirm-stdin refuses a piped link preview", async () => {
  const output = answering({}, previewOf(linking));
  assert.notEqual(
    await output.run(["project", "unlink", "--confirm-stdin"]),
    0,
  );
  assert.match(output.stderr.join(""), /maia project link --confirm-stdin/u);
  assert.deepEqual(output.requests, []);
});
