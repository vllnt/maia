import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError, type MaiaTransport } from "@maiaos/sdk";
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
const limits = {
  maxDepth: 2,
  maxLeasesPerSession: 8,
  maxLiveChildren: 4,
  maxMessagesPerMinute: 120,
} as const;
const shown = {
  guard: {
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
  },
  method: "project.guard.show",
} as const;
const set = {
  commandId: "command_guard",
  delivery: "new",
  expectedRevision: "0",
  guard: {
    limits,
    projectId: "project_01",
    revision: "1",
    schemaVersion: "maia.session-guard/v1",
    source: "project",
    updatedAt: at,
  },
  method: "project.guard.set",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_guard",
    createdAt: at,
    eventCursor: "3",
    method: "project.guard.set",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "project_01", type: "project_guard" },
    updatedAt: at,
  },
} as const;
const setArguments = [
  "set",
  "project_01",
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

/** The CLI over a scripted Node that records request payloads and answers each with `answer`. */
const fixture = (transport: (requests: unknown[]) => MaiaTransport) => {
  const requests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(transport(requests))),
    ),
  );
  return {
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr,
    stdout,
  };
};

const answering = (answer: ScriptedAnswer) =>
  fixture((requests) => scriptedTransport(() => answer, requests));

const errorOf = (line: string | undefined) =>
  (
    JSON.parse(line ?? "") as {
      readonly error: { readonly code: string };
      readonly recovery?: { readonly commandId: string };
    }
  ).error.code;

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
    "project_01\tsource=default\trevision=0\tmaxDepth=1\tmaxLiveChildren=8\tmaxMessagesPerMinute=60\tmaxLeasesPerSession=8\n",
  );
});

void test("project guard set replaces all four limits at the expected revision with the caller's command id", async () => {
  const output = answering({ ok: true, result: set });
  assert.equal(
    await output.run([
      "--json",
      "project",
      "guard",
      ...setArguments,
      "--command-id",
      "command_guard",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "project.guard.set",
      parameters: {
        commandId: "command_guard",
        expectedRevision: "0",
        limits,
        projectId: "project_01",
      },
    },
  ]);
  assert.deepEqual(JSON.parse(output.stdout.join("")), {
    ok: true,
    result: { command: "project.guard.set", result: set },
  });
});

void test("project guard set without a command id sends a fresh one that an unknown outcome names", async () => {
  const output = fixture((requests) => ({
    request: (envelope) => {
      requests.push(envelope.payload);
      return Promise.reject(new MaiaClientError("outcome_unknown", "Lost."));
    },
  }));
  assert.equal(
    await output.run(["--json", "project", "guard", ...setArguments]),
    76,
  );
  const [request] = output.requests as [
    { readonly parameters: { readonly commandId: string } },
  ];
  assert.match(request.parameters.commandId, /^command_[0-9a-f]{32}$/u);
  const failure = JSON.parse(output.stderr.join("")) as {
    readonly error: { readonly code: string };
    readonly recovery: { readonly commandId: string };
  };
  assert.equal(failure.error.code, "outcome_unknown");
  assert.equal(failure.recovery.commandId, request.parameters.commandId);
});

void test("project guard set rejects a missing, non-integer or out-of-bounds limit before the Node", async () => {
  const output = answering({ ok: true, result: set });
  const withLimit = (option: string, value: string) =>
    setArguments.map((token, index) =>
      setArguments[index - 1] === option ? value : token,
    );
  const codes = await Promise.all(
    [
      setArguments.slice(0, -2),
      withLimit("--max-depth", "5"),
      withLimit("--max-depth", "0"),
      withLimit("--max-live-children", "2.5"),
      withLimit("--max-messages-per-minute", "601"),
      ["show"],
      ["lift", "project_01"],
    ].map((tokens) => output.run(["--json", "project", "guard", ...tokens])),
  );
  assert.deepEqual(codes, [64, 64, 64, 64, 64, 64, 64]);
  assert.deepEqual(output.requests, []);
  assert.match(
    output.stderr[1] ?? "",
    /Option '--max-depth' must be an integer from 1 to 4\./u,
  );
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
