import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError, type MaiaTransport } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../index.js";
import {
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const at = "2026-10-02T12:00:00.000Z";
const limits = {
  maxDepth: 2,
  maxLeasesPerSession: 8,
  maxLiveChildren: 4,
  maxMessagesPerMinute: 120,
} as const;
const current = {
  approvalGrants: { coordinator: "none" },
  browserNetwork: "public",
  limits: {
    maxDepth: 1,
    maxLeasesPerSession: 8,
    maxLiveChildren: 8,
    maxMessagesPerMinute: 60,
  },
  projectId: "project_01",
  revision: "0",
  schemaVersion: "maia.session-guard/v1",
  source: "default",
} as const;
const shown = { guard: current, method: "project.guard.show" } as const;
const proof = "p".repeat(43);
const inputDigest = `sha256:${"b".repeat(64)}`;
const change = {
  commandId: "command_guard",
  expectedRevision: "0",
  limits,
  projectId: "project_01",
} as const;
const confirmation = { ...change, inputDigest, proof } as const;
const previewed = {
  ...confirmation,
  actorId: "actor_local_user",
  approvalGrants: { coordinator: "none" },
  browserNetwork: "public",
  current,
  expiresAt: "2026-10-02T12:00:30.000Z",
  issuedAt: at,
  method: "project.guard.preview",
} as const;
const confirmed = {
  commandId: "command_guard",
  delivery: "new",
  expectedRevision: "0",
  guard: {
    approvalGrants: { coordinator: "none" },
    browserNetwork: "public",
    limits,
    projectId: "project_01",
    revision: "1",
    schemaVersion: "maia.session-guard/v1",
    source: "project",
    updatedAt: at,
  },
  inputDigest,
  method: "project.guard.confirm",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_guard",
    createdAt: at,
    eventCursor: "3",
    method: "project.guard.confirm",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "project_01", type: "project_guard" },
    updatedAt: at,
  },
} as const;
const previewArguments = [
  "set",
  "project_01",
  "--dry-run",
  "--expected-revision",
  "0",
  "--max-depth",
  "2",
  "--max-live-children",
  "4",
  "--max-messages-per-minute",
  "120",
  "--max-leases-per-session",
  "8",
] as const;

/** The CLI over a scripted Node that records request payloads; stdin is `input` as JSON. */
const fixture = (
  transport: (requests: unknown[]) => MaiaTransport,
  input: unknown = confirmation,
) => {
  const requests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: (request) =>
      Effect.sync(() => {
        assert.deepEqual(request, {
          label: "preview",
          maxBytes: 65_536,
          maxChunks: 256,
        });
        return JSON.stringify(input);
      }),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(transport(requests))),
      NO_REMOTE_NODES,
    ),
  );
  return {
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr,
    stdout,
  };
};

const answering = (answer: ScriptedAnswer, input?: unknown) =>
  fixture((requests) => scriptedTransport(() => answer, requests), input);

const errorOf = (line: string | undefined) =>
  (JSON.parse(line ?? "") as { readonly error: { readonly code: string } })
    .error.code;

void test("project guard show reads one Project's guards and prints the lossless result", async () => {
  const output = answering({ ok: true, result: shown });
  assert.equal(
    await output.run(["--json", "project", "guard", "show", "project_01"]),
    0,
  );
  assert.deepEqual(output.requests, [
    { method: "project.guard.show", parameters: { projectId: "project_01" } },
  ]);
  assert.deepEqual(JSON.parse(output.stdout.join("")), {
    ok: true,
    result: { command: "project.guard.show", result: shown },
  });
});

void test("project guard show text names the source, revision and four limits", async () => {
  const output = answering({ ok: true, result: shown });
  assert.equal(await output.run(["project", "guard", "show", "project_01"]), 0);
  assert.equal(
    output.stdout.join(""),
    "project_01\tsource=default\trevision=0\tmaxDepth=1\tmaxLiveChildren=8\tmaxMessagesPerMinute=60\tmaxLeasesPerSession=8\tapprovalCoordinator=none\tbrowserNetwork=public\n",
  );
});

void test("project guard preview sends all four limits at the expected revision; JSON carries the confirmation", async () => {
  const output = answering({ ok: true, result: previewed });
  assert.equal(
    await output.run([
      "--json",
      "project",
      "guard",
      ...previewArguments,
      "--command-id",
      "command_guard",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    { method: "project.guard.preview", parameters: change },
  ]);
  assert.deepEqual(JSON.parse(output.stdout.join("")), {
    ok: true,
    result: { command: "project.guard.preview", result: previewed },
  });
});

void test("project guard preview names only the approval grants the person gave", async () => {
  const output = answering({
    ok: true,
    result: {
      ...previewed,
      approvalGrants: { coordinator: "decide" },
    },
  });
  assert.equal(
    await output.run([
      "--json",
      "project",
      "guard",
      ...previewArguments,
      "--command-id",
      "command_guard",
      "--approval-coordinator",
      "decide",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "project.guard.preview",
      parameters: { ...change, approvalGrants: { coordinator: "decide" } },
    },
  ]);
  const refused = answering({ ok: true, result: previewed });
  const codes = await Promise.all(
    [
      ["--approval-coordinator", "all"],
      ["--approval-orchestrator", "none"],
      ["--approval-orchestrator"],
    ].map((extra) =>
      refused.run([
        "--json",
        "project",
        "guard",
        ...previewArguments,
        ...extra,
      ]),
    ),
  );
  assert.deepEqual(codes, [64, 64, 64]);
  assert.deepEqual(refused.requests, []);
});

void test("project guard preview passes a browser network the person names and refuses any other", async () => {
  const output = answering({
    ok: true,
    result: { ...previewed, browserNetwork: "private" },
  });
  assert.equal(
    await output.run([
      "--json",
      "project",
      "guard",
      ...previewArguments,
      "--command-id",
      "command_guard",
      "--browser-network",
      "private",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "project.guard.preview",
      parameters: { ...change, browserNetwork: "private" },
    },
  ]);
  const refused = answering({ ok: true, result: previewed });
  assert.equal(
    await refused.run([
      "--json",
      "project",
      "guard",
      ...previewArguments,
      "--browser-network",
      "loopback",
    ]),
    64,
  );
  assert.deepEqual(refused.requests, []);
});

void test("project guard preview text shows current and proposed limits without the proof", async () => {
  const output = fixture((requests) =>
    scriptedTransport((payload) => {
      const { parameters } = payload as {
        readonly parameters: { readonly commandId: string };
      };
      return {
        ok: true,
        result: { ...previewed, commandId: parameters.commandId },
      };
    }, requests),
  );
  assert.equal(await output.run(["project", "guard", ...previewArguments]), 0);
  const [request] = output.requests as [
    { readonly parameters: { readonly commandId: string } },
  ];
  assert.match(request.parameters.commandId, /^command_[0-9a-f]{32}$/u);
  const text = output.stdout.join("");
  assert.equal(
    text,
    "project_01\tsource=default\trevision=0\tmaxDepth=1\tmaxLiveChildren=8\tmaxMessagesPerMinute=60\tmaxLeasesPerSession=8\tapprovalCoordinator=none\tbrowserNetwork=public\tcurrent\n" +
      `project_01\tproposed\tmaxDepth=2\tmaxLiveChildren=4\tmaxMessagesPerMinute=120\tmaxLeasesPerSession=8\tapprovalCoordinator=none\tbrowserNetwork=public\tcommand=${request.parameters.commandId}\texpires=2026-10-02T12:00:30.000Z\n`,
  );
  assert.equal(text.includes(proof), false);
});

void test("project guard confirm sends the exact stdin confirmation and prints the receipt", async () => {
  const output = answering({ ok: true, result: confirmed });
  assert.equal(
    await output.run(["--json", "project", "guard", "set", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(output.requests, [
    { method: "project.guard.confirm", parameters: confirmation },
  ]);
  assert.deepEqual(JSON.parse(output.stdout.join("")), {
    ok: true,
    result: { command: "project.guard.confirm", result: confirmed },
  });
  const text = answering({ ok: true, result: confirmed });
  assert.equal(
    await text.run(["project", "guard", "set", "--confirm-stdin"]),
    0,
  );
  assert.equal(
    text.stdout.join(""),
    "project_01\tsource=project\trevision=1\tmaxDepth=2\tmaxLiveChildren=4\tmaxMessagesPerMinute=120\tmaxLeasesPerSession=8\tapprovalCoordinator=none\tbrowserNetwork=public\treceipt_01\tnew\n",
  );
});

void test("an unknown confirmation outcome names its command id to reconcile", async () => {
  const output = fixture((requests) => ({
    request: (envelope) => {
      requests.push(envelope.payload);
      return Promise.reject(new MaiaClientError("outcome_unknown", "Lost."));
    },
  }));
  assert.equal(
    await output.run(["--json", "project", "guard", "set", "--confirm-stdin"]),
    76,
  );
  assert.deepEqual(JSON.parse(output.stderr.join("")), {
    error: {
      code: "outcome_unknown",
      message: "Local request outcome unknown.",
      retryable: false,
    },
    ok: false,
    recovery: { commandId: "command_guard" },
  });
});

void test("project guard rejects bad limits, inexact confirmations and unknown actions before the Node", async () => {
  const withLimit = (option: string, value: string) =>
    previewArguments.map((token, index) =>
      previewArguments[index - 1] === option ? value : token,
    );
  const output = answering({ ok: true, result: previewed });
  const codes = await Promise.all(
    [
      previewArguments.slice(0, -2),
      withLimit("--max-depth", "5"),
      withLimit("--max-depth", "0"),
      withLimit("--max-live-children", "2.5"),
      withLimit("--max-messages-per-minute", "601"),
      ["confirm"],
      ["confirm", "--input-stdin", "extra"],
      ["show"],
      ["set", "project_01"],
    ].map((tokens) => output.run(["--json", "project", "guard", ...tokens])),
  );
  assert.deepEqual(codes, [64, 64, 64, 64, 64, 64, 64, 64, 64]);
  assert.ok(
    output.stderr.some((line) =>
      line.includes("Option '--max-depth' must be an integer from 1 to 4."),
    ),
  );
  const inexact = await Promise.all(
    [
      { ...confirmation, expectedRevision: "x" },
      { ...confirmation, proof: "short" },
      change,
    ].map(async (input) => {
      const refused = answering({ ok: true, result: confirmed }, input);
      const code = await refused.run([
        "--json",
        "project",
        "guard",
        "set",
        "--confirm-stdin",
      ]);
      return [code, refused.requests.length];
    }),
  );
  assert.deepEqual(inexact, [
    [64, 0],
    [64, 0],
    [64, 0],
  ]);
  assert.deepEqual(output.requests, []);
});

void test("a refused role exits 77, a full guard 75 and the depth guard 70", async () => {
  const exits = await Promise.all(
    [
      ["role_denied", false],
      ["guard_live_children_exceeded", true],
      ["guard_leases_per_session_exceeded", true],
      ["guard_messages_per_minute_exceeded", true],
      ["guard_depth_exceeded", false],
    ].map(async ([code, retryable]) => {
      const output = answering({
        error: { code, message: "Refused.", retryable },
        ok: false,
      });
      const exit = await output.run([
        "--json",
        "project",
        "guard",
        "show",
        "project_01",
      ]);
      return [exit, errorOf(output.stderr[0])];
    }),
  );
  assert.deepEqual(exits, [
    [77, "role_denied"],
    [75, "guard_live_children_exceeded"],
    [75, "guard_leases_per_session_exceeded"],
    [75, "guard_messages_per_minute_exceeded"],
    [70, "guard_depth_exceeded"],
  ]);
});
