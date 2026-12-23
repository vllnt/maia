import assert from "node:assert/strict";
import test from "node:test";

import type { SessionPlacementShowResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";

import {
  type CliDependencies,
  type CliDependencyResolver,
  type CliIo,
  makeCli,
} from "../../index.js";
import { testEnvironment } from "../../testing/cli.js";
import { registeredNode } from "../../testing/remote-node.js";
import {
  exactReference,
  scriptedSessionNavigation,
} from "../../testing/scripted-node.js";

type Placement = SessionPlacementShowResult;

const NOW = Date.parse("2026-11-19T10:00:00.000Z");
const FRESH = "2026-11-19T09:59:55.000Z";
const FROZEN = "2026-11-19T09:00:00.000Z";
const REASON = "Every codex-cli account is disabled or signed out.";
const workspaceId = `workspace_${"e".repeat(32)}`;
const at = "2026-11-19T09:59:00.000Z";

const host = (observedAt: string) => ({
  diskFreePercent: 50,
  loadPerCpu: 0.2,
  memoryAvailablePercent: 60,
  observedAt,
});

/** A Node that can take a Session of codex-cli: one signed-in account and room. */
const ready = (observedAt = FRESH): Placement => ({
  capacity: {
    activeSessions: 1,
    host: host(observedAt),
    maximumActiveSessions: 8,
  },
  executor: { accounts: 1, id: "codex-cli", registered: true },
  login: "signed-in",
  method: "session.placement.show",
  ready: true,
});

/** A Node with the executor installed but no account signed in. */
const signedOut: Placement = {
  capacity: { activeSessions: 0, host: host(FRESH), maximumActiveSessions: 8 },
  executor: { accounts: 0, id: "codex-cli", registered: true },
  login: "signed-out",
  method: "session.placement.show",
  ready: false,
  reason: REASON,
  refusal: { code: "configuration_invalid" },
};

const created = {
  delivery: "new",
  method: "session.create",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_01",
    createdAt: at,
    eventCursor: "8",
    method: "session.create",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "session_01", type: "session" },
    updatedAt: at,
  },
  session: {
    createdAt: at,
    id: "session_01",
    projectId: "project_01",
    revision: "1",
    schemaVersion: 4,
    state: "idle",
    updatedAt: at,
    workspaceId,
    workspaceRevision: "2",
  },
} as const;

/** What a test Node says of codex-cli, whether it answers and which Workspace it holds. */
type TestNode = {
  readonly down?: true;
  readonly holds?: readonly string[];
  readonly placement: Placement;
};

/** One test Node's operations; `calls` gets `<node> <operation>` for each one it receives. */
const testNode = (
  name: string,
  { down, holds = [], placement }: TestNode,
  calls: string[],
): Partial<CliDependencies> => ({
  ...scriptedSessionNavigation((payload) => {
    const { method } = payload as { readonly method: string };
    if (method === "reference.resolve")
      return exactReference(payload) ?? { error: {}, ok: false };
    calls.push(`${name} ${method}`);
    return down === true
      ? {
          error: {
            code: "node_unavailable",
            message: `Node ${name} is unreachable.`,
            retryable: true,
          },
          ok: false,
        }
      : { ok: true, result: placement };
  }),
  createSession: (input) =>
    Effect.sync(() => {
      calls.push(`${name} session.create ${input.executor ?? ""}`);
      return placement.ready
        ? { ok: true, value: created }
        : {
            error: {
              code: "configuration_invalid",
              message: placement.reason ?? "",
              retryable: false,
            },
            ok: false,
          };
    }),
  showWorkspace: (id) =>
    Effect.sync(() => {
      calls.push(`${name} workspace.show ${id}`);
      return holds.includes(id)
        ? { ok: true, value: { method: "workspace.show" } as never }
        : {
            error: {
              code: "resource_not_found",
              message: "Not on this Node.",
              retryable: false,
            },
            ok: false,
          };
    }),
});

/** This machine's Node (`local`) and the remote Nodes it registered, as this CLI reaches them. */
const fleet = (nodes: Readonly<Record<string, TestNode>>) => {
  const calls: string[] = [];
  const bound = new Map(
    Object.entries(nodes).map(([name, node]) => [
      name,
      testNode(name, node, calls),
    ]),
  );
  const registered = Object.keys(nodes).filter((name) => name !== "local");
  const resolver: CliDependencyResolver = (_profile, remote) =>
    (remote === undefined
      ? {
          ...bound.get("local"),
          listRemoteNodes: () =>
            Effect.sync(() => {
              calls.push("local node.remote.list");
              return {
                ok: true,
                value: {
                  method: "node.remote.list",
                  nodes: registered.map((name) => registeredNode(name)),
                },
              };
            }),
        }
      : (bound.get(remote.name) ?? {})) as CliDependencies;
  return { calls, resolver };
};

/** Runs one invocation at a fixed time: its exit code and output. */
const run = (resolver: CliDependencyResolver, argv: readonly string[]) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  };
  return Effect.runPromise(
    TestClock.setTime(NOW).pipe(
      Effect.andThen(makeCli(resolver)(argv, "0.0.0", io)),
      Effect.provide(testEnvironment([])),
      Effect.provide(TestClock.layer()),
      Effect.map((code) => ({
        code,
        stderr: stderr.join(""),
        stdout: stdout.join(""),
      })),
    ),
  );
};

type Merged = {
  readonly ok: boolean;
  readonly result: {
    readonly command: string;
    readonly result: {
      readonly items: readonly (Placement & {
        readonly node: string;
        readonly reading: string;
      })[];
      readonly nodes: readonly {
        readonly error?: { readonly code: string; readonly message: string };
        readonly node: string;
        readonly reachability: string;
      }[];
    };
  };
};

const SHOW = ["session", "placement", "show", "--harness", "codex-cli"];
const CREATE = [
  "session",
  "create",
  "--workspace",
  workspaceId,
  "--harness",
  "codex-cli",
  "--command-id",
  "command_01",
];

void test("the preview asks every Node, shows each Node's own answer and only reads", async () => {
  const { calls, resolver } = fleet({
    alpha: { placement: ready() },
    beta: { placement: signedOut },
    local: { placement: ready() },
  });
  const output = await run(resolver, ["--json", ...SHOW]);
  assert.equal(output.code, 0);
  assert.equal(output.stderr, "");
  const { result } = JSON.parse(output.stdout) as Merged;
  assert.equal(result.command, "session.placement.show");
  assert.deepEqual(
    result.result.items.map(({ node, reading, ready: ok, reason }) => [
      node,
      ok,
      reading,
      reason,
    ]),
    [
      ["local", true, "live", undefined],
      ["alpha", true, "live", undefined],
      ["beta", false, "live", REASON],
    ],
  );
  assert.deepEqual(
    result.result.nodes.map(({ node, reachability }) => [node, reachability]),
    [
      ["local", "reachable"],
      ["alpha", "reachable"],
      ["beta", "reachable"],
    ],
  );
  assert.deepEqual(calls.toSorted(), [
    "alpha session.placement.show",
    "beta session.placement.show",
    "local node.remote.list",
    "local session.placement.show",
  ]);
});

void test("the preview text lines up each Node's login, room, host and reason", async () => {
  const { resolver } = fleet({
    beta: { placement: signedOut },
    local: { placement: ready() },
  });
  const output = await run(resolver, SHOW);
  const rows = output.stdout
    .trimEnd()
    .split("\n")
    .map((line) => line.split(/ {2,}/u));
  assert.deepEqual(rows[0], [
    "NODE",
    "EXECUTOR",
    "READY",
    "LOGIN",
    "ACCOUNTS",
    "ACTIVE",
    "LOAD/CPU",
    "MEM FREE",
    "DISK FREE",
    "READING",
    "LIMIT",
    "REASON",
  ]);
  assert.deepEqual(rows.slice(1), [
    [
      "local",
      "codex-cli",
      "yes",
      "signed-in",
      "1",
      "1/8",
      "0.20",
      "60%",
      "50%",
      "live",
      "-",
      "-",
    ],
    [
      "beta",
      "codex-cli",
      "no",
      "signed-out",
      "0",
      "0/8",
      "0.20",
      "60%",
      "50%",
      "live",
      "configuration_invalid",
      REASON,
    ],
  ]);
});

void test("the preview text names the limit that refuses, with its units", async () => {
  const host = { code: "saturated", saturation: "host" } as const;
  const limits: readonly (readonly [Placement["refusal"], string])[] = [
    [
      { ...host, measured: 8.456, required: 10, resource: "disk" },
      "disk 8.46% free, min 10%",
    ],
    [
      { ...host, measured: 4, required: 10, resource: "memory" },
      "memory 4% free, min 10%",
    ],
    [
      { ...host, measured: 3, required: 1.5, resource: "cpu" },
      "cpu 3 load/CPU, max 1.5",
    ],
    [{ ...host, resource: "disk" }, "disk unreadable"],
    [{ code: "saturated", measured: 8, required: 8 }, "sessions 8/8"],
    [{ code: "saturated", saturation: "account" }, "account"],
    [{ code: "held" }, "held"],
  ];
  const { resolver } = fleet(
    Object.fromEntries(
      limits.map(([refusal], index) => [
        index === 0 ? "local" : `node-${String(index)}`,
        { placement: { ...signedOut, ...(refusal && { refusal }) } },
      ]),
    ),
  );
  const output = await run(resolver, SHOW);
  assert.deepEqual(
    output.stdout
      .trimEnd()
      .split("\n")
      .slice(1)
      .map((line) => line.split(/ {2,}/u).at(-2)),
    limits.map(([, text]) => text),
  );
});

void test("a Node that did not answer is unknown beside the others, never ready", async () => {
  const { resolver } = fleet({
    alpha: { placement: ready() },
    beta: { down: true, placement: ready() },
    local: { placement: ready() },
  });
  const json = await run(resolver, ["--json", ...SHOW]);
  assert.equal(json.code, 69);
  const { ok, result } = JSON.parse(json.stdout) as Merged;
  assert.equal(ok, false);
  assert.deepEqual(
    result.result.items.map(({ node }) => node),
    ["local", "alpha"],
  );
  assert.deepEqual(
    result.result.nodes.find(({ node }) => node === "beta"),
    {
      error: {
        code: "node_unavailable",
        message: "Node beta is unreachable.",
        retryable: true,
      },
      node: "beta",
      reachability: "unknown",
    },
  );
  const text = await run(resolver, SHOW);
  assert.match(text.stdout, /\nunknown: beta: Node beta is unreachable\.\n$/u);
  assert.doesNotMatch(text.stdout, /\nbeta\s/u);
});

void test("a host reading older than the ask deadline reads stale, one inside it live", async () => {
  const { resolver } = fleet({
    alpha: { placement: ready("2026-11-19T09:59:48.000Z") },
    beta: { placement: ready("2026-11-19T09:59:47.999Z") },
    local: { placement: ready(FROZEN) },
  });
  const output = await run(resolver, ["--json", ...SHOW]);
  const { result } = JSON.parse(output.stdout) as Merged;
  assert.deepEqual(
    result.result.items.map(({ node, reading }) => [node, reading]),
    [
      ["local", "stale"],
      ["alpha", "live"],
      ["beta", "stale"],
    ],
  );
});

void test("--node asks that Node alone and prints its own answer, unlabeled", async () => {
  const { calls, resolver } = fleet({
    alpha: { placement: ready() },
    beta: { placement: signedOut },
    local: { placement: ready() },
  });
  const output = await run(resolver, ["--json", "--node", "beta", ...SHOW]);
  assert.equal(output.code, 0);
  const { result } = JSON.parse(output.stdout) as {
    readonly result: {
      readonly command: string;
      readonly result: Placement & { readonly reading: string };
    };
  };
  assert.equal(result.command, "session.placement.show");
  assert.deepEqual(result.result, { ...signedOut, reading: "live" });
  assert.deepEqual(calls, ["beta session.placement.show"]);
});

void test("a create on a Node with the executor logged out is refused with the reason the preview gave", async () => {
  const { calls, resolver } = fleet({
    alpha: { placement: ready() },
    beta: { placement: signedOut },
    local: { placement: ready() },
  });
  const preview = await run(resolver, ["--json", "--node", "beta", ...SHOW]);
  const previewed = (
    JSON.parse(preview.stdout) as {
      readonly result: { readonly result: Placement };
    }
  ).result.result;
  calls.length = 0;
  const output = await run(resolver, ["--json", "--node", "beta", ...CREATE]);
  assert.notEqual(output.code, 0);
  const { error } = JSON.parse(output.stderr) as {
    readonly error: { readonly code: string; readonly message: string };
  };
  assert.equal(error.code, "configuration_invalid");
  assert.equal(error.message, previewed.reason);
  assert.deepEqual(calls, ["beta session.create codex-cli"]);
});

void test("a create on the Node a person names runs there and nowhere else", async () => {
  const { calls, resolver } = fleet({
    alpha: { placement: ready() },
    beta: { placement: ready() },
    local: { placement: ready() },
  });
  const output = await run(resolver, ["--json", "--node", "alpha", ...CREATE]);
  assert.equal(output.code, 0);
  assert.deepEqual(calls, ["alpha session.create codex-cli"]);
});

void test("Maia never places a Session: a Workspace on two Nodes refuses the create without --node, whatever their room", async () => {
  const { calls, resolver } = fleet({
    alpha: { holds: [workspaceId], placement: ready() },
    beta: { holds: [workspaceId], placement: ready() },
    local: { placement: signedOut },
  });
  const output = await run(resolver, ["--json", ...CREATE]);
  assert.equal(output.code, 64);
  const { error } = JSON.parse(output.stderr) as {
    readonly error: { readonly code: string };
  };
  assert.equal(error.code, "node_ambiguous");
  assert.deepEqual(
    calls.filter((call) => call.includes("session.create")),
    [],
  );
  assert.deepEqual(
    calls.filter((call) => call.includes("session.placement.show")),
    [],
  );
});

void test("a Workspace on one Node creates there, and a refusal there fails over to no other Node", async () => {
  const { calls, resolver } = fleet({
    alpha: { placement: ready() },
    beta: { holds: [workspaceId], placement: signedOut },
    local: { placement: ready() },
  });
  const output = await run(resolver, ["--json", ...CREATE]);
  assert.notEqual(output.code, 0);
  assert.equal(
    (
      JSON.parse(output.stderr) as {
        readonly error: { readonly message: string };
      }
    ).error.message,
    REASON,
  );
  assert.deepEqual(
    calls.filter((call) => call.includes("session.create")),
    ["beta session.create codex-cli"],
  );
});

void test("the preview needs one executor id and takes nothing else", async () => {
  const { calls, resolver } = fleet({ local: { placement: ready() } });
  const outputs = await Promise.all(
    [
      ["session", "placement", "show"],
      ["session", "placement", "show", "--harness", "Codex CLI"],
      [...SHOW, "extra"],
    ].map((argv) => run(resolver, ["--json", ...argv])),
  );
  assert.deepEqual(
    outputs.map(({ code }) => code),
    [64, 64, 64],
  );
  assert.deepEqual(calls, []);
});
