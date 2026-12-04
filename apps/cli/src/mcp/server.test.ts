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
import { runWithCliServices } from "../testing/cli.js";
import { NODE_STATUS } from "../testing/node-status.js";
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

void test("the MCP server lists coordinator tools and answers calls over stdio", () =>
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
    assert.equal(names.length, 65);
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
            ? {
                ok: true,
                result: {
                  actorId: "actor_session_a",
                  allowedActions: ["context.show"],
                  attachmentUsed: false,
                  contextRevision: "1",
                  credential: "session",
                  expiresAt: "2026-10-23T14:00:00.000Z",
                  issuedAt: "2026-10-23T12:00:00.000Z",
                  method: "context.show",
                  principal: { id: "session_a", kind: "session" },
                  related: {
                    sessionId: "session_a",
                    workspaceId: "workspace_a",
                  },
                  role,
                  schemaVersion: INVOCATION_CONTEXT_SCHEMA_VERSION,
                },
              }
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
  "turn_send",
  "turn_show",
];

void test("a Session's MCP server lists the child tools for the orchestrator role only", async () => {
  const orchestrator = await listSessionTools("orchestrator");
  const worker = await listSessionTools("worker");
  const unusable = await listSessionTools(undefined, "authentication_failed");
  assert.deepEqual(unusable.toSorted(), worker.toSorted());
  CHILD_TOOLS.forEach((name) => {
    assert.ok(orchestrator.includes(name), `orchestrator lacks ${name}`);
    assert.ok(!worker.includes(name), `worker has ${name}`);
  });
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
    environment.MAIA_CLI_TEST_RUNTIME_ROOT = runtimeRoot;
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
      assert.equal(Array.isArray(listed.tools) ? listed.tools.length : 0, 65);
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
