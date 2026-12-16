import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  coordinatorToolDefinitions,
  INVOCATION_CONTEXT_SCHEMA_VERSION,
  localNodeRequestPayloadSchema,
  type SessionToolFacts,
  showSessionTools,
  workerToolDefinitions,
} from "@maiaos/sdk";
import {
  type Cause,
  Effect,
  Layer,
  Predicate,
  Queue,
  Sink,
  Stream,
} from "effect";
import * as Stdio from "effect/Stdio";

import {
  type CliNodeOperations,
  makeCliNodeOperations,
} from "../local-node/index.js";
import { runtimeRootHome, runWithCliServices } from "../testing/cli.js";
import { NODE_STATUS } from "../testing/node-status.js";
import { assertPinned } from "../testing/pins.js";
import {
  answeringTransport,
  scriptedConnection,
  scriptedConnector,
  scriptedTransport,
} from "../testing/scripted-node.js";

import type { ToolReach } from "./routing.js";
import {
  coordinatorMcpLayer,
  serveCoordinatorMcp,
  SessionRoleUnreadable,
  type ToolFleet,
  toolResult,
} from "./server.js";

const CLI_BIN_PATH = fileURLToPath(
  new URL("../../dist/bin/maia.mjs", import.meta.url),
);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const node = makeCliNodeOperations({
  connector: scriptedConnector(
    scriptedConnection(answeringTransport(NODE_STATUS)),
  ),
  discoveryOptions: {},
});

type Wire = {
  readonly input: Queue.Queue<Uint8Array, Cause.Done>;
  readonly output: Queue.Queue<unknown>;
};

/** Standard I/O as queues of newline-delimited JSON-RPC messages. */
const makeWire = Effect.gen(function* () {
  const input = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const output = yield* Queue.unbounded<unknown>();
  const pending = { text: "" };
  const layer = Stdio.layerTest({
    stdin: Stream.fromQueue(input),
    stdout: () =>
      Sink.forEach((chunk: string | Uint8Array) => {
        const lines = (
          pending.text +
          (Predicate.isString(chunk) ? chunk : decoder.decode(chunk))
        ).split("\n");
        pending.text = lines.pop() ?? "";
        return Effect.forEach(
          lines.filter((line) => line.trim() !== ""),
          (line) => Queue.offer(output, JSON.parse(line)),
          { discard: true },
        );
      }),
  });
  return { layer, wire: { input, output } };
});

const responseTo = (
  wire: Wire,
  id: number,
): Effect.Effect<Readonly<Record<string, unknown>>> =>
  Effect.flatMap(Queue.take(wire.output), (message) =>
    Predicate.isObject(message) && message.id === id
      ? Effect.succeed(message)
      : responseTo(wire, id),
  );

type Request = {
  readonly id: number;
  readonly method: string;
  readonly params?: object;
};

const request = (wire: Wire, message: Request) =>
  Effect.andThen(
    Queue.offer(
      wire.input,
      encoder.encode(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`),
    ),
    responseTo(wire, message.id),
  );

const initialize = (wire: Wire) =>
  Effect.andThen(
    request(wire, {
      id: 1,
      method: "initialize",
      params: {
        capabilities: {},
        clientInfo: { name: "test", version: "0" },
        protocolVersion: "2025-06-18",
      },
    }),
    Queue.offer(
      wire.input,
      encoder.encode(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      ),
    ),
  );

const resultOf = (response: Readonly<Record<string, unknown>>) => {
  const { result } = response;
  if (!Predicate.isObject(result)) throw new Error("No result.");
  return result;
};

void test("the MCP server lists the pinned coordinator tools and answers calls over stdio", (context) =>
  runWithCliServices(
    Effect.scoped(
      Effect.gen(function* () {
        const { layer, wire } = yield* makeWire;
        yield* Effect.forkScoped(
          Layer.launch(
            coordinatorMcpLayer(node, "0.0.0-test").pipe(Layer.provide(layer)),
          ),
        );
        yield* initialize(wire);
        const listed = resultOf(
          yield* request(wire, { id: 2, method: "tools/list", params: {} }),
        );
        const status = resultOf(
          yield* request(wire, {
            id: 3,
            method: "tools/call",
            params: { name: "node_status" },
          }),
        );
        const invalid = resultOf(
          yield* request(wire, {
            id: 4,
            method: "tools/call",
            params: { arguments: { mode: "all" }, name: "turn_wait" },
          }),
        );
        return { invalid, listed, status };
      }),
    ).pipe(Effect.timeout("10 seconds")),
  ).then(({ invalid, listed, status }) => {
    const tools = Array.isArray(listed.tools) ? listed.tools : [];
    const names = tools.map((tool: unknown) =>
      Predicate.hasProperty(tool, "name") ? tool.name : undefined,
    );
    assertPinned(context, names.map(String), "mcp/tools.pin.txt");
    assert.deepEqual(
      names.map(String).toSorted(),
      coordinatorToolDefinitions()
        .map(({ name }) => name)
        .toSorted(),
    );
    assert.ok(names.includes("agents_list"));
    assert.ok(names.includes("agents_show"));
    assert.ok(!names.includes("agents_change_preview"));
    assert.ok(names.includes("connection_detect"));
    assert.ok(names.includes("routine_list"));
    assert.ok(names.includes("routine_show"));
    assert.ok(names.includes("routine_runs"));
    assert.ok(!names.includes("routine_pause"));
    assert.ok(names.includes("approval_list"));
    assert.ok(names.includes("approval_show"));
    assert.ok(names.includes("approval_respond"));
    assert.ok(names.includes("port_lease_acquire"));
    assert.ok(names.includes("run_ledger_task_settle"));
    assert.ok(names.includes("project_guard_show"));
    assert.ok(names.includes("session_diff"));
    assert.ok(names.includes("session_archive"));
    assert.ok(names.includes("turn_send"));
    assert.ok(names.includes("session_command_list"));
    assert.ok(names.includes("session_command_send"));
    assert.ok(!names.includes("session_command_preview"));
    assert.ok(!names.includes("session_command_confirm"));
    assert.ok(names.includes("turn_queue_list"));
    assert.ok(names.includes("turn_cancel"));
    assert.ok(names.includes("turn_queue_promote"));
    assert.ok(!names.includes("turn_queue_edit"));
    assert.ok(names.includes("session_events_list"));
    assert.ok(names.includes("discovery_sessions_list"));
    assert.ok(names.includes("session_history_read"));
    assert.ok(names.includes("node_update_show"));
    assert.ok(names.includes("node_update_pause"));
    assert.ok(names.includes("node_update_resume"));
    assert.ok(!names.some((name) => String(name).includes("rollback")));
    assert.ok(!names.includes("node_update_apply"));
    const contents: unknown[] = Array.isArray(status.content)
      ? status.content
      : [];
    assert.equal(contents.length, 1);
    const [content] = contents;
    assert.ok(
      Predicate.hasProperty(content, "text") &&
        typeof content.text === "string",
    );
    assert.equal(content.text, JSON.stringify(JSON.parse(content.text)));
    assert.deepEqual(
      { ...content, text: JSON.parse(content.text) },
      { text: NODE_STATUS, type: "text" },
    );
    assert.equal(invalid.isError, true);
    assert.match(JSON.stringify(invalid.content), /invalid_argument/u);
  }));

const contextFor = (role: "orchestrator" | "worker") => ({
  actorId: "actor_session_a",
  allowedActions: ["context.show"],
  attachmentUsed: false,
  contextRevision: "1",
  credential: "session",
  expiresAt: "2026-10-23T14:00:00.000Z",
  issuedAt: "2026-10-23T12:00:00.000Z",
  method: "context.show",
  principal: { id: "session_a", kind: "session" },
  related: { sessionId: "session_a", workspaceId: "workspace_a" },
  role,
  schemaVersion: INVOCATION_CONTEXT_SCHEMA_VERSION,
});

/** A scripted Node whose `context.show` names `role` (or fails with `code`), refusing every other call. */
const sessionNodeFor = (
  role?: "orchestrator" | "worker",
  code = "role_denied",
) =>
  makeCliNodeOperations({
    connector: scriptedConnector(
      scriptedConnection(
        scriptedTransport((payload) =>
          Predicate.hasProperty(payload, "method") &&
          payload.method === "context.show" &&
          role !== undefined
            ? { ok: true, result: contextFor(role) }
            : {
                error: {
                  code,
                  message: "Not allowed.",
                  retryable: false,
                },
                ok: false,
              },
        ),
      ),
    ),
    discoveryOptions: {},
  });

/** A Session's MCP server over a scripted Node whose `context.show` names `role` (or fails with `code`). */
const listSessionTools = (role?: "orchestrator" | "worker", code?: string) =>
  runWithCliServices(
    Effect.scoped(
      Effect.gen(function* () {
        const { layer, wire } = yield* makeWire;
        yield* Effect.forkScoped(
          Layer.launch(
            coordinatorMcpLayer(sessionNodeFor(role, code), "0.0.0-test", {
              worker: true,
            }).pipe(Layer.provide(layer)),
          ),
        );
        yield* initialize(wire);
        const listed = resultOf(
          yield* request(wire, { id: 2, method: "tools/list", params: {} }),
        );
        return (Array.isArray(listed.tools) ? listed.tools : []).map(
          (tool: unknown) =>
            Predicate.hasProperty(tool, "name") ? String(tool.name) : "",
        );
      }),
    ).pipe(Effect.timeout("10 seconds")),
  );

const CHILD_TOOLS = [
  "session_create",
  "session_show",
  "session_start",
  "session_stop",
  "turn_cancel",
  "turn_queue_edit",
  "turn_queue_list",
  "turn_queue_promote",
  "turn_send",
];

void test("a Session's MCP server lists the child tools for the orchestrator role only, and the read of a child's turn for both", async () => {
  const orchestrator = await listSessionTools("orchestrator");
  const worker = await listSessionTools("worker");
  const unusable = await listSessionTools(undefined, "authentication_failed");
  assert.deepEqual(unusable.toSorted(), worker.toSorted());
  CHILD_TOOLS.forEach((name) => {
    assert.ok(orchestrator.includes(name), `orchestrator lacks ${name}`);
    assert.ok(!worker.includes(name), `worker has ${name}`);
  });
  assert.ok(orchestrator.includes("turn_show") && worker.includes("turn_show"));
  assert.deepEqual(
    worker.toSorted(),
    workerToolDefinitions()
      .map(({ name }) => name)
      .toSorted(),
  );
  assert.deepEqual(
    orchestrator.toSorted(),
    workerToolDefinitions("orchestrator")
      .map(({ name }) => name)
      .toSorted(),
  );
});

void test("a Session's MCP server does not start when its context.show fails for another reason than its credential, and names the Node's error", async () => {
  const failed = await runWithCliServices(
    Effect.scoped(
      Effect.gen(function* () {
        const { layer } = yield* makeWire;
        return yield* Layer.launch(
          coordinatorMcpLayer(sessionNodeFor(), "0.0.0-test", {
            worker: true,
          }).pipe(Layer.provide(layer)),
        ).pipe(Effect.flip);
      }),
    ).pipe(Effect.timeout("10 seconds")),
  );
  assert.ok(failed instanceof SessionRoleUnreadable);
  assert.match(
    failed.message,
    /context\.show failed \(role_denied: Not allowed\.\)/u,
  );
});

const REFUSED = {
  error: { code: "role_denied", message: "Not allowed.", retryable: false },
  ok: false,
} as const;

/**
 * A scripted Node that answers a Session as the Node does: its context, its
 * status and the tools `facts` give it now, with the groups the request loads.
 */
const projectingNode = (
  facts: () => SessionToolFacts,
  requests: unknown[] = [],
): CliNodeOperations =>
  makeCliNodeOperations({
    connector: scriptedConnector(
      scriptedConnection(
        scriptedTransport((payload) => {
          const parsed = localNodeRequestPayloadSchema.safeParse(payload);
          if (!parsed.success) return REFUSED;
          const { data } = parsed;
          if (data.method === "context.show")
            return { ok: true, result: contextFor(facts().role) };
          if (data.method === "session.tools.show")
            return {
              ok: true,
              result: showSessionTools(facts(), data.parameters.load),
            };
          return data.method === "node.status"
            ? { ok: true, result: NODE_STATUS }
            : REFUSED;
        }, requests),
      ),
    ),
    discoveryOptions: {},
  });

/** Every message the server writes up to the response to `id`, that response last. */
const messagesTo = (
  wire: Wire,
  id: number,
  seen: readonly unknown[] = [],
): Effect.Effect<readonly unknown[]> =>
  Effect.flatMap(Queue.take(wire.output), (message) =>
    Predicate.isObject(message) && message.id === id
      ? Effect.succeed([...seen, message])
      : messagesTo(wire, id, [...seen, message]),
  );

/** The methods of the notifications the server writes before it answers `message`. */
const notifiedBefore = (wire: Wire, message: Request) =>
  Effect.andThen(
    Queue.offer(
      wire.input,
      encoder.encode(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`),
    ),
    Effect.map(messagesTo(wire, message.id), (messages) =>
      messages
        .slice(0, -1)
        .map((sent) =>
          Predicate.hasProperty(sent, "method") ? String(sent.method) : "",
        ),
    ),
  );

/** The tools a `tools/list` names and the bytes that list costs on the wire. */
const listTools = (wire: Wire, id: number) =>
  Effect.map(
    request(wire, { id, method: "tools/list", params: {} }),
    (response) => {
      const { tools } = resultOf(response);
      return {
        bytes: encoder.encode(JSON.stringify(tools)).length,
        names: (Array.isArray(tools) ? tools : [])
          .map((tool: unknown) =>
            Predicate.hasProperty(tool, "name") ? String(tool.name) : "",
          )
          .toSorted(),
      };
    },
  );

const callTool = (id: number, name: string, input: object = {}): Request => ({
  id,
  method: "tools/call",
  params: { arguments: input, name },
});

/** A Session's MCP server over `sessionNode`, initialized, for `use` to talk to. */
const withSessionServer = <TValue>(
  sessionNode: CliNodeOperations,
  use: (wire: Wire) => Effect.Effect<TValue>,
) =>
  runWithCliServices(
    Effect.scoped(
      Effect.gen(function* () {
        const { layer, wire } = yield* makeWire;
        yield* Effect.forkScoped(
          Layer.launch(
            coordinatorMcpLayer(sessionNode, "0.0.0-test", {
              worker: true,
            }).pipe(Layer.provide(layer)),
          ),
        );
        yield* initialize(wire);
        return yield* use(wire);
      }),
    ).pipe(Effect.timeout("10 seconds")),
  );

const LEAF: SessionToolFacts = {
  canCreateChild: false,
  children: 0,
  liveChildren: 0,
  manager: false,
  project: true,
  relists: true,
  role: "worker",
};
const MAIN: SessionToolFacts = {
  ...LEAF,
  canCreateChild: true,
  manager: true,
  role: "orchestrator",
};
const DEFAULT = [
  "context_show",
  "inbox_post",
  "secret_http",
  "secret_reference",
  "secret_request",
  "session_tools_show",
];
const PROJECT = [
  "project_guard_show",
  "project_knowledge_search",
  "session_list",
  "session_search",
];
const SPAWN = ["session_create"];
const CHILDREN = [
  "approval_list",
  "approval_respond",
  "approval_show",
  "session_show",
  "session_start",
  "session_stop",
  "turn_send",
  "turn_show",
];
const everyToolOf = (role?: "orchestrator"): string[] =>
  workerToolDefinitions(role).map(({ name }) => name);

/**
 * What each kind of Session starts with: its exact tools and the most bytes
 * that list may cost on the wire. A tool added to a starting group, or a
 * longer description of one, fails here; move the tool to a group a Session
 * loads on demand before raising a budget. An executor that lists tools once
 * gets every group, so its budget grows with each tool: +1 KiB each for the
 * `pulls` group, and +1 KiB more for the orchestrator, whose list
 * holds both `pulls` and `queue` (43,156 B). The `routines` group's three
 * reads (TOOLS-PARITY) bring them to 26,619 B and 46,208 B, and the `fork`
 * group's two proposals (TOOLS-PARITY slice 2) to 28,536 B and 48,125 B.
 * BROWSER-1's six browser tools take them to 33,117 B and 52,706 B, so
 * they held 33 and 52 KiB. SECRET-REQUEST's `secret_reference` and
 * `secret_http`, trimmed to their plain facts, take them to 34,665 B and
 * 54,254 B, which they hold. `session_tools_show` names every group it
 * loads: with `browser` an orchestrator with no Project starts with
 * 4,365 B, so it holds 4.5 KiB. SEARCH-ALL-NODES adds `session_search` to
 * the `project` group a Project's main Session starts with: its 6,926 B
 * become 7,467 B, so that budget rises by the measured 541 B, to 7,709 B
 * (no on-demand group fits a Project read). The same 541 B take the two
 * lists-once budgets to the measured 35,206 B and 54,795 B. MUSTREAD-1's
 * `inbox_post` sits in the on-demand `inbox` group, so no starting list
 * grows; the lists-once budgets rise to the measured 36,150 B and
 * 55,711 B. A worker reads the turns of a child a person spawned under it,
 * so a lists-once worker starts with `turn_show` too: 36,560 B.
 * KNOWLEDGE K1's `pages` group sits on demand, so no starting list grows;
 * the lists-once budgets rise to the measured 42,394 B (a worker's five
 * Page tools) and 64,464 B (an orchestrator's eight). Of those,
 * `project_page_patch` alone passes 1.2 KiB: it names who may change
 * which block, the rule a Session needs before it writes.
 * CONNECTORS gives `session_create` its optional `tools` and `mcpServers`,
 * so a Session can start its child with a chosen set; each list that holds
 * it rises to its measured size: 4,748 B, 7,850 B and 14,510 B, and the
 * orchestrator's lists-once 64,785 B.
 * KNOWLEDGE K2's `goal_list` sits in the on-demand `goals` group, so no
 * starting list grows; with `board_task_list`'s `inProjectId` it raises
 * the lists-once budgets to the measured 43,293 B and 65,311 B.
 * Default Sessions now start with inbox and secrets. The wire measures
 * 4,291 B for workers and capped orchestrators, 7,500 B with spawn,
 * 10,602 B for a Project's main Session and 17,156 B with a live child.
 * SESSION-TRIGGERS B's four trigger tools sit in the on-demand `triggers`
 * group; `session_tools_show` names it in fewer bytes than before, so no
 * starting list grows. The tools list their IDs as plain text, which the
 * Node checks, and take the lists-once budgets to the measured 45,708 B
 * and 67,780 B (+2,415 B and +2,469 B).
 * BACKGROUND-WORK puts its tools in the on-demand `runtime` and `queue`
 * groups, so no starting list grows; beside the trigger tools it takes
 * the lists-once budgets to the measured 46,984 B (a worker's two)
 * and 70,883 B (an orchestrator's four), +1,276 B and +3,103 B.
 * The `pull_request` trigger source gives `trigger_create` a link target,
 * its 13 topic names and `until`, which a Session needs to wait on its
 * pull request: the lists-once budgets rise by 423 B each; no starting
 * list grows.
 * SESSION-TRIAGE's `snoozed` filter on `session_list` takes the main
 * Session's two lists to the measured 10,645 B and 17,199 B, and the
 * lists-once budgets to
 * 47,450 B and 71,349 B (+43 B each, the filter's schema alone).
 * CI-CHECKS's `pr_checks_log_read` and `pr_checks_rerun_preview` in the
 * `pulls` group take the lists-once budgets to the measured 48,697 B and
 * 72,596 B (+1,247 B each); no starting list grows.
 * SHIP-PR's `session_git_ship_preview` and `pr_merge_preview` sit in the
 * same on-demand group, so no starting list grows; trimmed to their
 * fields, without the pins a person's preview sets, they raise the
 * lists-once budgets to the measured 50,263 B and 74,154 B.
 * VISUAL-VERIFY's `before` on `browser_screenshot`, in the on-demand
 * `browser` group, records a before and after pair: no starting list
 * grows, and the lists-once budgets rise to the measured 50,576 B and
 * 74,467 B (+313 B each). Its dev preview adds `browser_preview_start`
 * and `browser_preview_stop` to that on-demand group: no starting list
 * grows, and the lists-once budgets rise to the measured 52,002 B and
 * 75,893 B (+1,426 B each).
 */
const STARTING_TOOLS: readonly (readonly [
  kind: string,
  facts: SessionToolFacts,
  tools: readonly string[],
  budget: number,
])[] = [
  ["a Session of a Project", LEAF, DEFAULT, 4291],
  ["a Session with no Project", { ...LEAF, project: false }, DEFAULT, 4291],
  [
    "an orchestrator at the depth limit",
    { ...MAIN, canCreateChild: false, manager: false },
    DEFAULT,
    4291,
  ],
  [
    "an orchestrator with no Project",
    { ...MAIN, project: false },
    [...DEFAULT, ...SPAWN],
    7500,
  ],
  [
    "a Project's main Session",
    MAIN,
    [...DEFAULT, ...PROJECT, ...SPAWN],
    10_645,
  ],
  [
    "a main Session with a live child",
    { ...MAIN, children: 1, liveChildren: 1 },
    [...DEFAULT, ...PROJECT, ...SPAWN, ...CHILDREN],
    17_199,
  ],
  [
    "a Session whose executor lists tools once",
    { ...LEAF, relists: false },
    everyToolOf(),
    52_002,
  ],
  [
    "a main Session whose executor lists tools once",
    { ...MAIN, relists: false },
    everyToolOf("orchestrator"),
    75_893,
  ],
];

STARTING_TOOLS.forEach(([kind, facts, tools, budget]) => {
  void test(`${kind} starts with exactly its tools, within ${String(budget)} bytes`, async () => {
    const listed = await withSessionServer(
      projectingNode(() => facts),
      (wire) => listTools(wire, 2),
    );
    assert.deepEqual(listed.names, tools.toSorted());
    assert.ok(
      listed.bytes <= budget,
      `${kind} starts with ${String(listed.bytes)} bytes of tools, over its ${String(budget)} budget.`,
    );
  });
});

void test("a Session loads a group: the server says the list changed before the tool's result, and keeps the group", async () => {
  const requests: unknown[] = [];
  const seen = await withSessionServer(
    projectingNode(() => LEAF, requests),
    (wire) =>
      Effect.gen(function* () {
        const start = yield* listTools(wire, 2);
        const hidden = yield* request(wire, callTool(3, "node_status"));
        const loading = yield* notifiedBefore(
          wire,
          callTool(4, "session_tools_show", { load: ["runtime"] }),
        );
        const loaded = yield* listTools(wire, 5);
        const quiet = yield* notifiedBefore(wire, callTool(6, "node_status"));
        const kept = yield* listTools(wire, 7);
        return { hidden, kept, loaded, loading, quiet, start };
      }),
  );
  assert.deepEqual(seen.start.names, DEFAULT);
  assert.match(JSON.stringify(seen.hidden), /node_status/u);
  assert.ok(
    "error" in seen.hidden || resultOf(seen.hidden).isError === true,
    "a tool the list hides answered a call",
  );
  assert.deepEqual(seen.loading, ["notifications/tools/list_changed"]);
  assert.deepEqual(
    seen.loaded.names,
    [
      ...DEFAULT,
      "node_status",
      "port_lease_acquire",
      "port_lease_list",
      "port_lease_release",
      "port_lease_renew",
      "session_background_list",
      "session_background_mark",
    ].toSorted(),
  );
  assert.deepEqual(seen.quiet, []);
  assert.deepEqual(seen.kept.names, seen.loaded.names);
  assert.deepEqual(
    requests
      .filter(
        (sent) =>
          Predicate.hasProperty(sent, "method") &&
          sent.method === "session.tools.show",
      )
      .map((sent) =>
        Predicate.hasProperty(sent, "parameters") ? sent.parameters : undefined,
      ),
    [
      {},
      { load: ["inbox", "secrets", "runtime"] },
      { load: ["inbox", "runtime", "secrets"] },
    ],
  );
});

void test("a Session's tools follow its facts: a child's tools appear when it lives and leave when it ended", async () => {
  const now = { facts: MAIN };
  const seen = await withSessionServer(
    projectingNode(() => now.facts),
    (wire) =>
      Effect.gen(function* () {
        const before = yield* listTools(wire, 2);
        now.facts = { ...MAIN, children: 1, liveChildren: 1 };
        const born = yield* notifiedBefore(wire, callTool(3, "context_show"));
        const live = yield* listTools(wire, 4);
        now.facts = { ...MAIN, children: 1 };
        const ended = yield* notifiedBefore(wire, callTool(5, "context_show"));
        const after = yield* listTools(wire, 6);
        return { after, before, born, ended, live };
      }),
  );
  assert.deepEqual(
    seen.before.names,
    [...DEFAULT, ...PROJECT, ...SPAWN].toSorted(),
  );
  assert.deepEqual(seen.born, ["notifications/tools/list_changed"]);
  assert.deepEqual(
    seen.live.names,
    [...DEFAULT, ...PROJECT, ...SPAWN, ...CHILDREN].toSorted(),
  );
  assert.deepEqual(seen.ended, ["notifications/tools/list_changed"]);
  assert.deepEqual(seen.after.names, seen.before.names);
});

const sessionId = `session_${"b".repeat(32)}`;

/** Node alpha holds every ID and answers each call with its name, recording the call. */
const alphaReach =
  (calls: string[]): ToolReach =>
  (operation) =>
    Effect.sync(() => {
      calls.push(operation);
      return { ok: true, value: { method: operation, node: "alpha" } };
    });

/** Node alpha, registered beside this machine's. */
const alphaFleet = (calls: string[]): ToolFleet => ({
  bind: () => alphaReach(calls),
  chosen: false,
  listRemoteNodes: () =>
    Effect.succeed({ ok: true, value: { nodes: [{ name: "alpha" }] } }),
  node: "local",
});

/** This machine's Node holds no Session. */
const absent = () => ({
  error: {
    code: "resource_not_found",
    message: "No such Session.",
    retryable: false,
  },
  ok: false as const,
});

/** One `session_show` call to a server over `served`, given `fleet`. */
const showOver = (
  served: CliNodeOperations,
  worker: boolean,
  fleet: ToolFleet,
) =>
  runWithCliServices(
    Effect.scoped(
      Effect.gen(function* () {
        const { layer, wire } = yield* makeWire;
        yield* Effect.forkScoped(
          Layer.launch(
            coordinatorMcpLayer(served, "0.0.0-test", { fleet, worker }).pipe(
              Layer.provide(layer),
            ),
          ),
        );
        yield* initialize(wire);
        return resultOf(
          yield* request(wire, {
            id: 2,
            method: "tools/call",
            params: { arguments: { sessionId }, name: "session_show" },
          }),
        );
      }),
    ).pipe(Effect.timeout("10 seconds")),
  );

void test("the coordinator server sends a call to the Node that holds its ID; a Session's server keeps it on its own Node", async () => {
  const calls: string[] = [];
  const local = makeCliNodeOperations({
    connector: scriptedConnector(scriptedConnection(scriptedTransport(absent))),
    discoveryOptions: {},
  });
  const routed = await showOver(local, false, alphaFleet(calls));
  const kept = await showOver(
    sessionNodeFor("orchestrator"),
    true,
    alphaFleet(calls),
  );
  assert.deepEqual(routed.content, [
    {
      text: JSON.stringify({ method: "session.show", node: "alpha" }),
      type: "text",
    },
  ]);
  assert.equal(kept.isError, true);
  assert.match(JSON.stringify(kept.content), /role_denied/u);
  assert.deepEqual(calls, ["session.show", "session.show"]);
});

void test("closing standard input ends the server with exit code 0", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const { layer, wire } = yield* makeWire;
      yield* Queue.end(wire.input);
      return yield* serveCoordinatorMcp(node, "0.0.0-test", { stdio: layer });
    }).pipe(Effect.timeout("10 seconds")),
  ).then((code) => {
    assert.equal(code, 0);
  }));

void test("a failed call reports the Node error and the command id to reconcile", () => {
  const result = toolResult({
    error: { code: "outcome_unknown", message: "Lost.", retryable: false },
    ok: false,
    recovery: { commandId: "command_a" },
  });
  assert.equal(result.isError, true);
  assert.deepEqual(result.content, [
    {
      text: JSON.stringify({
        error: { code: "outcome_unknown", message: "Lost.", retryable: false },
        recovery: { commandId: "command_a" },
      }),
      type: "text",
    },
  ]);
});

void test("a screenshot answers its PNG as image content and the rest as text", () => {
  const value = {
    image: { artifactId: "artifact_01", bytes: 3, data: "iVBO", sha256: "a" },
    method: "browser.screenshot",
  };
  assert.deepEqual(toolResult({ ok: true, value }).content, [
    {
      text: JSON.stringify({
        image: { artifactId: "artifact_01", bytes: 3, sha256: "a" },
        method: "browser.screenshot",
      }),
      type: "text",
    },
    {
      data: new Uint8Array(Buffer.from("iVBO", "base64")),
      mimeType: "image/png",
      type: "image",
    },
  ]);
  const replayed = { ...value, image: { artifactId: "artifact_01" } };
  assert.deepEqual(toolResult({ ok: true, value: replayed }).content, [
    { text: JSON.stringify(replayed), type: "text" },
  ]);
});

void test("a server that cannot start exits with code 1", () =>
  runWithCliServices(
    serveCoordinatorMcp(node, "0.0.0-test", {
      stdio: Layer.effect(Stdio.Stdio, Effect.die(new Error("No stdio."))),
    }).pipe(Effect.timeout("10 seconds")),
  ).then((code) => {
    assert.equal(code, 1);
  }));

type Child = {
  readonly exit: Promise<null | number>;
  readonly lines: Queue.Queue<unknown>;
  /** Every line the process wrote to standard output, valid JSON or not. */
  readonly output: string[];
  readonly stderr: string[];
  readonly stdin: NodeJS.WritableStream;
};

/** The exact built CLI as `maia mcp`, isolated from any real Node profile. */
const spawnBuiltMcp = (
  runtimeRoot: string,
  options: readonly string[] = [],
): Effect.Effect<Child> =>
  Effect.gen(function* () {
    const lines = yield* Queue.unbounded<unknown>();
    const environment = { ...process.env };
    environment.MAIA_TEST_MODE = "1";
    environment.MAIA_HOME = runtimeRootHome(runtimeRoot);
    const child = spawn(process.execPath, [CLI_BIN_PATH, ...options, "mcp"], {
      env: environment,
    });
    const stderr: string[] = [];
    child.stderr.on("data", (chunk: Buffer) => stderr.push(String(chunk)));
    const output: string[] = [];
    createInterface({ input: child.stdout }).on("line", (line) => {
      output.push(line);
      Queue.offerUnsafe(lines, JSON.parse(line));
    });
    const exit = new Promise<null | number>((resolve) => {
      child.on("exit", resolve);
    });
    return { exit, lines, output, stderr, stdin: child.stdin };
  });

const send = (child: Child, message: object) =>
  Effect.sync(() => child.stdin.write(`${JSON.stringify(message)}\n`));

const answer = (
  child: Child,
  id: number,
): Effect.Effect<Readonly<Record<string, unknown>>> =>
  Effect.flatMap(Queue.take(child.lines), (message) =>
    Predicate.isObject(message) && message.id === id
      ? Effect.succeed(message)
      : answer(child, id),
  );

const talkToBuiltMcp = (child: Child) =>
  Effect.gen(function* () {
    yield* send(child, {
      id: 1,
      jsonrpc: "2.0",
      method: "initialize",
      params: {
        capabilities: {},
        clientInfo: { name: "test", version: "0" },
        protocolVersion: "2025-06-18",
      },
    });
    const initialized = resultOf(yield* answer(child, 1));
    yield* send(child, { jsonrpc: "2.0", method: "notifications/initialized" });
    yield* send(child, { id: 2, jsonrpc: "2.0", method: "tools/list" });
    const listed = resultOf(yield* answer(child, 2));
    yield* send(child, {
      id: 3,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: {}, name: "node_status" },
    });
    const status = resultOf(yield* answer(child, 3));
    yield* Effect.sync(() => child.stdin.end());
    const code = yield* Effect.promise(() => child.exit);
    return { code, initialized, listed, status };
  });

void test("the built maia mcp serves over real stdio, reports a missing Node and exits 0", () => {
  const runtimeRoot = mkdtempSync(join(tmpdir(), "maia-mcp-"));
  return Effect.runPromise(
    spawnBuiltMcp(runtimeRoot).pipe(
      Effect.flatMap((child) =>
        talkToBuiltMcp(child).pipe(
          Effect.map((result) => ({ ...result, stderr: child.stderr })),
        ),
      ),
      Effect.timeout("20 seconds"),
    ),
  )
    .then(({ code, initialized, listed, status, stderr }) => {
      assert.equal(
        Predicate.hasProperty(initialized.serverInfo, "name")
          ? initialized.serverInfo.name
          : undefined,
        "maia",
      );
      assert.equal(Array.isArray(listed.tools) ? listed.tools.length : 0, 71);
      assert.equal(status.isError, true);
      assert.match(JSON.stringify(status.content), /node_unavailable/u);
      assert.equal(code, 0);
      assert.deepEqual(stderr, []);
    })
    .finally(() => {
      rmSync(runtimeRoot, { force: true, recursive: true });
    });
});

void test("the built maia mcp writes only JSON-RPC 2.0 frames to standard output, with --node and --json set", () => {
  const runtimeRoot = mkdtempSync(join(tmpdir(), "maia-mcp-"));
  return Effect.runPromise(
    spawnBuiltMcp(runtimeRoot, ["--node", "probe-node", "--json"]).pipe(
      Effect.flatMap((child) =>
        talkToBuiltMcp(child).pipe(
          Effect.map((result) => ({
            ...result,
            output: child.output,
            stderr: child.stderr,
          })),
        ),
      ),
      Effect.timeout("20 seconds"),
    ),
  )
    .then(({ code, output, stderr }) => {
      assert.equal(output.length >= 3, true);
      output.forEach((line) => {
        assert.equal(
          (JSON.parse(line) as { jsonrpc?: string }).jsonrpc,
          "2.0",
          line,
        );
      });
      assert.equal(code, 0);
      assert.deepEqual(stderr, []);
    })
    .finally(() => {
      rmSync(runtimeRoot, { force: true, recursive: true });
    });
});
