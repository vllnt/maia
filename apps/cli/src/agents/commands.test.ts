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

const at = "2026-10-02T12:00:00.000Z";
const agentId = `agent_${"a".repeat(32)}`;
const digest = `sha256:${"c".repeat(64)}`;
const proof = "q".repeat(43);
const spec = {
  accountableActorId: "actor_local_user",
  connectionId: "connection_01",
  effort: "high",
  harness: "claude-code",
  instruction: "Review pull requests.",
  name: "Reviewer",
  placement: "local",
} as const;
const record = {
  contentDigest: digest,
  createdAt: at,
  id: agentId,
  projectId: "project_01",
  revision: "1",
  schemaVersion: "maia.agent/v1",
  spec,
  state: "active",
  updatedAt: at,
} as const;
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_agent",
  createdAt: at,
  eventCursor: "3",
  method: "agents.change.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: agentId, type: "agent" },
  updatedAt: at,
} as const;
const created = { kind: "create", projectId: "project_01", spec } as const;
const disabling = {
  agentId,
  expectedRevision: "1",
  kind: "disable",
} as const;
const confirmation = { inputDigest: digest, proof } as const;
const previewOf = (change: typeof created | typeof disabling) =>
  ({
    ...confirmation,
    actorId: "actor_local_user",
    agentId,
    change,
    commandId: "command_agent",
    ...(change.kind === "create" ? {} : { current: record }),
    expiresAt: "2026-10-02T12:00:30.000Z",
    issuedAt: at,
    method: "agents.change.preview",
  }) as const;
const confirmedCreate = {
  actorId: "actor_local_user",
  agent: record,
  commandId: "command_agent",
  delivery: "new",
  inputDigest: digest,
  kind: "create",
  method: "agents.change.confirm",
  receipt,
} as const;
const createFlags = [
  "--project",
  "project_01",
  "--name",
  "Reviewer",
  "--harness",
  "claude-code",
  "--accountable",
  "actor_local_user",
  "--instruction",
  "Review pull requests.",
  "--connection",
  "connection_01",
  "--effort",
  "high",
  "--command-id",
  "command_agent",
] as const;

/** The CLI over a scripted Node that records request payloads; stdin is `input` as JSON. */
const fixture = (
  answer: (payload: unknown) => ScriptedAnswer,
  options: { readonly input?: unknown; readonly reply?: string } = {},
) => {
  const requests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    ...(options.reply === undefined
      ? {}
      : {
          interactive: true,
          prompt: () => Effect.succeed(options.reply),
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

const answering = (result: unknown, options?: { input?: unknown }) =>
  fixture(() => ({ ok: true, result }), options);

void test("agents list reads one Project's Agents and prints one line each", async () => {
  const list = { items: [record], method: "agents.list" } as const;
  const output = answering(list);
  assert.equal(
    await output.run([
      "agents",
      "list",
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
      method: "agents.list",
      parameters: { limit: 5, projectId: "project_01", state: "active" },
    },
  ]);
  assert.match(
    output.stdout.join(""),
    new RegExp(
      `^AGENT +STATE +REVISION +HARNESS +NAME\\n${agentId} +active +1 +claude-code +Reviewer\\n$`,
      "u",
    ),
  );
  const json = answering(list);
  assert.equal(
    await json.run(["--json", "agents", "list", "--project", "project_01"]),
    0,
  );
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    ok: true,
    result: { command: "agents.list", result: list },
  });
});

void test("agents detect prints one line per harness and the user scope, in text and JSON", async () => {
  const detected = {
    harnesses: [
      {
        folders: [{ path: "~/.claude/skills", scope: "user" }],
        found: true,
        id: "claude-code",
        version: "2.1.0",
      },
      { folders: [], found: false, id: "codex-cli" },
    ],
    method: "agents.detect",
    scopes: { user: { status: "ok" } },
  } as const;
  const user = answering(detected);
  assert.equal(await user.run(["agents", "detect"]), 0);
  assert.deepEqual(user.requests, [
    { method: "agents.detect", parameters: {} },
  ]);
  assert.equal(
    user.stdout.join(""),
    "claude-code\t2.1.0\tuser:~/.claude/skills\ncodex-cli\tnot found\nuser\tok\n",
  );
  const json = answering(detected);
  assert.equal(await json.run(["--json", "agents", "detect"]), 0);
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    ok: true,
    result: { command: "agents.detect", result: detected },
  });
});

void test("agents detect keeps the result and exits 70 with ok false when the user scope is unavailable", async () => {
  const detected = {
    harnesses: [
      { folders: [], found: true, id: "claude-code", version: "2.1.0" },
      { folders: [], found: false, id: "codex-cli" },
    ],
    method: "agents.detect",
    scopes: {
      user: { reason: "failed", status: "unavailable" },
    },
  } as const;
  const text = answering(detected);
  assert.equal(await text.run(["agents", "detect"]), 70);
  assert.equal(
    text.stdout.join(""),
    "claude-code\t2.1.0\ncodex-cli\tnot found\nuser\tunavailable\tfailed\n",
  );
  const json = answering(detected);
  assert.equal(await json.run(["--json", "agents", "detect"]), 70);
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    error: {
      code: "failed",
      message: "The user Skills folders are unavailable: failed.",
      retryable: false,
    },
    ok: false,
    result: { command: "agents.detect", result: detected },
  });
});

void test("agents detect names the shared folder and the fix when Maia's data lies below one", async () => {
  const detected = {
    harnesses: [{ folders: [], found: false, id: "claude-code" }],
    method: "agents.detect",
    scopes: {
      user: {
        folder: "/var/tmp",
        reason: "read_denial_shared_ancestor",
        status: "unavailable",
      },
    },
  } as const;
  const hint =
    "Maia's runtime folder or Maia home lies below the shared folder /var/tmp, which other users can write, so the Node will not read Skills. Set XDG_RUNTIME_DIR (or runtime.root) and MAIA_HOME to private folders, for example under $HOME, then restart the Node.";
  const text = answering(detected);
  assert.equal(await text.run(["agents", "detect"]), 70);
  assert.equal(
    text.stdout.join(""),
    "claude-code\tnot found\nuser\tunavailable\tread_denial_shared_ancestor\t/var/tmp\n",
  );
  assert.equal(text.stderr.join(""), `${hint}\n`);
  const json = answering(detected);
  assert.equal(await json.run(["--json", "agents", "detect"]), 70);
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    error: {
      code: "read_denial_shared_ancestor",
      message:
        "The user Skills folders are unavailable: read_denial_shared_ancestor.",
      retryable: false,
    },
    hint,
    ok: false,
    result: { command: "agents.detect", result: detected },
  });
});

void test("agents detect writes no control character of the folder into the hint", async () => {
  const detected = {
    harnesses: [{ folders: [], found: false, id: "claude-code" }],
    method: "agents.detect",
    scopes: {
      user: {
        folder: "/var/tmp\u001B[2J",
        reason: "read_denial_shared_ancestor",
        status: "unavailable",
      },
    },
  } as const;
  const text = answering(detected);
  assert.equal(await text.run(["agents", "detect"]), 70);
  assert.ok(text.stderr.join("").includes("the shared folder /var/tmp"));
  assert.ok(!text.stderr.join("").includes("\u001B"));
  assert.ok(!text.stdout.join("").includes("\u001B"));
  const json = answering(detected);
  assert.equal(await json.run(["--json", "agents", "detect"]), 70);
  const output: unknown = JSON.parse(json.stdout.join(""));
  assert.ok(
    typeof output === "object" &&
      output !== null &&
      "hint" in output &&
      typeof output.hint === "string" &&
      !output.hint.includes("\u001B"),
  );
});

void test("agents detect refuses a positional and an unknown option", async () => {
  const output = answering({});
  assert.notEqual(await output.run(["agents", "detect", "extra"]), 0);
  assert.notEqual(await output.run(["agents", "detect", "--bogus", "x"]), 0);
  assert.notEqual(
    await output.run(["agents", "detect", "--project", "project_01"]),
    0,
  );
  assert.deepEqual(output.requests, []);
});

void test("agents show reads the current or a named revision", async () => {
  const shown = { agent: record, method: "agents.show" } as const;
  const output = answering(shown);
  assert.equal(await output.run(["agents", "show", agentId]), 0);
  assert.equal(
    await output.run(["agents", "show", agentId, "--revision", "1"]),
    0,
  );
  assert.deepEqual(output.requests, [
    { method: "agents.show", parameters: { agentId } },
    { method: "agents.show", parameters: { agentId, revision: "1" } },
  ]);
  const text = output.stdout.join("");
  assert.match(
    text,
    new RegExp(`^${agentId}\\tactive\\t1\\tclaude-code\\t`, "u"),
  );
  assert.match(text, /connection=connection_01/u);
  assert.match(text, /effort=high/u);
  assert.match(text, /accountable=actor_local_user/u);
  assert.match(text, /Review pull requests\./u);
});

void test("agents create --dry-run sends the whole spec to the preview and keeps the proof out of text", async () => {
  const preview = previewOf(created);
  const json = answering(preview);
  assert.equal(
    await json.run(["--json", "agents", "create", "--dry-run", ...createFlags]),
    0,
  );
  assert.deepEqual(json.requests, [
    {
      method: "agents.change.preview",
      parameters: { change: created, commandId: "command_agent" },
    },
  ]);
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    ok: true,
    result: { command: "agents.change.preview", result: preview },
  });
  const text = answering(preview);
  assert.equal(
    await text.run(["agents", "create", "--dry-run", ...createFlags]),
    0,
  );
  assert.match(text.stdout.join(""), /^create\t/u);
  assert.match(text.stdout.join(""), new RegExp(agentId, "u"));
  assert.equal(text.stdout.join("").includes(proof), false);
});

void test("agents create --confirm-stdin sends the exact piped confirmation and prints the receipt", async () => {
  const confirmationInput = {
    ...confirmation,
    change: created,
    commandId: "command_agent",
  };
  const output = answering(confirmedCreate, {
    input: { ...previewOf(created) },
  });
  assert.equal(
    await output.run(["--json", "agents", "create", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(output.requests, [
    { method: "agents.change.confirm", parameters: confirmationInput },
  ]);
  const text = answering(confirmedCreate, { input: previewOf(created) });
  assert.equal(await text.run(["agents", "create", "--confirm-stdin"]), 0);
  assert.equal(
    text.stdout.join(""),
    `${agentId}\tactive\t1\treceipt_01\tnew\n`,
  );
});

void test("--confirm-stdin refuses a preview of another change than its leaf names", async () => {
  const revising = {
    agentId,
    expectedRevision: "1",
    kind: "revise",
    spec,
  } as const;
  const previews = {
    create: previewOf(created),
    disable: previewOf(disabling),
    revise: { ...previewOf(disabling), change: revising },
  } as const;
  const leaves = ["create", "disable", "revise"] as const;
  const outcomes = await Promise.all(
    leaves.flatMap((leaf) =>
      leaves
        .filter((kind) => kind !== leaf)
        .map(async (kind) => {
          const output = answering(confirmedCreate, { input: previews[kind] });
          const code = await output.run([
            "--json",
            "agents",
            leaf,
            "--confirm-stdin",
          ]);
          return { code, requests: output.requests };
        }),
    ),
  );
  assert.deepEqual(
    outcomes,
    outcomes.map(() => ({ code: 64, requests: [] })),
  );
});

void test("agents revise sends the new spec at the expected revision", async () => {
  const revising = {
    agentId,
    expectedRevision: "1",
    kind: "revise",
    spec: { ...spec, name: "Reviewer 2" },
  } as const;
  const output = fixture(() => ({
    ok: true,
    result: { ...previewOf(disabling), change: revising },
  }));
  const flags = createFlags.filter(
    (_, index) => ![0, 1].includes(index),
  ) as readonly string[];
  assert.equal(
    await output.run([
      "agents",
      "revise",
      agentId,
      "--dry-run",
      "--expected-revision",
      "1",
      ...flags.map((flag) => (flag === "Reviewer" ? "Reviewer 2" : flag)),
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "agents.change.preview",
      parameters: { change: revising, commandId: "command_agent" },
    },
  ]);
});

void test("agents disable previews at the expected revision, then a person confirms at the terminal", async () => {
  const answers = new Map<string, unknown>([
    [
      "agents.change.confirm",
      {
        ...confirmedCreate,
        agent: { ...record, revision: "2", state: "disabled", updatedAt: at },
        kind: "disable",
        receipt: { ...receipt, aggregateRevision: "2" },
      },
    ],
    ["agents.change.preview", previewOf(disabling)],
  ]);
  const answer = (payload: unknown): ScriptedAnswer => ({
    ok: true,
    result: answers.get((payload as { readonly method: string }).method),
  });
  const flags = [
    "agents",
    "disable",
    agentId,
    "--expected-revision",
    "1",
    "--command-id",
    "command_agent",
  ];
  const accepted = fixture(answer, { reply: "y" });
  assert.equal(await accepted.run(flags), 0);
  assert.deepEqual(
    accepted.requests.map((request) => (request as { method: string }).method),
    ["agents.change.preview", "agents.change.confirm"],
  );
  assert.match(
    accepted.stderr.join(""),
    new RegExp(`^disable\\t${agentId}`, "u"),
  );
  const declined = fixture(answer, { reply: "n" });
  assert.equal(await declined.run(flags), 1);
  assert.deepEqual(
    declined.requests.map((request) => (request as { method: string }).method),
    ["agents.change.preview"],
  );
});

void test("agents refuse a bad spec, an inexact target or a missing confirmation before the Node", async () => {
  const without = (option: string) =>
    createFlags.filter(
      (token, index) => token !== option && createFlags[index - 1] !== option,
    );
  const withValue = (option: string, value: string) =>
    createFlags.map((token, index) =>
      createFlags[index - 1] === option ? value : token,
    );
  const output = answering(previewOf(created));
  const refusals = [
    ["create", "--dry-run", ...without("--project")],
    ["create", "--dry-run", ...without("--instruction")],
    ["create", "--dry-run", ...withValue("--harness", "other")],
    ["create", "--dry-run", ...withValue("--effort", "ultra")],
    ["create", "--dry-run", ...createFlags, "--skills", "[]"],
    ["create", "--dry-run", ...createFlags, "--fallbacks", "[]"],
    ["create", "--dry-run", ...withValue("--name", "")],
    ["revise", agentId, "--dry-run", ...createFlags],
    ["disable", agentId, "--dry-run"],
    ["disable", "--dry-run", "--expected-revision", "1"],
    ["show"],
    ["list"],
    ["create", ...createFlags],
  ];
  const codes = await Promise.all(
    refusals.map((tokens) => output.run(["--json", "agents", ...tokens])),
  );
  assert.deepEqual(
    codes,
    refusals.map(() => 64),
  );
  assert.deepEqual(output.requests, []);
});

void test("a refused role exits 77 and an unknown Agent 66", async () => {
  const exits = await Promise.all(
    [
      ["role_denied", false],
      ["resource_not_found", false],
    ].map(async ([code, retryable]) => {
      const output = fixture(() => ({
        error: { code, message: "Refused.", retryable },
        ok: false,
      }));
      return output.run(["--json", "agents", "show", agentId]);
    }),
  );
  assert.deepEqual(exits, [77, 66]);
});
