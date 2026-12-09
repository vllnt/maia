import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import {
  askEveryNode,
  type RemoteNodeRecord,
  type SessionStreamRecord,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Latch from "effect/Latch";
import * as Scheduler from "effect/Scheduler";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import type { FleetNode } from "../fleet/index.js";
import type { CliIo } from "../index.js";
import {
  type CliNodeOperations,
  type CliNodeResult,
  makeCliNodeOperations,
} from "../local-node/index.js";
import { makeMcpClient, type McpCliDependencies } from "../mcp/index.js";
import { makeAttachClient } from "../session/index.js";
import { makeTestCli } from "../testing/cli.js";
import {
  type AttachScript,
  type BridgeRequestFrame,
  type FakeHost,
  fakeSsh,
  missingSsh,
} from "../testing/fake-ssh.js";
import { NODE_STATUS } from "../testing/node-status.js";
import { registeredNode } from "../testing/remote-node.js";
import {
  absentNodeConnector,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

import { makeRemoteNodeConnector, openRemoteBridge } from "./connector.js";

const VERSION = "0.1.0-nightly.20261023.1";

/**
 * A local Node whose registry lists `nodes`, counting how often the CLI opens
 * it. Like a Node, it refuses the registry to a coordinator: node.remote.list
 * is no coordinator tool.
 */
const registry = (nodes: readonly RemoteNodeRecord[]) => {
  const opened = { count: 0 };
  const node = (marked: boolean) =>
    scriptedConnector(
      scriptedConnection(
        scriptedTransport(() =>
          marked
            ? {
                error: {
                  code: "role_denied",
                  message: "No.",
                  retryable: false,
                },
                ok: false,
              }
            : { ok: true, result: { method: "node.remote.list", nodes } },
        ),
      ),
    );
  const local: ReturnType<typeof node> = (options) => {
    opened.count += 1;
    return node(options.principal !== undefined)(options);
  };
  return { local, opened };
};

/** Routes to `name` as `--node` does, over a fake ssh; `failure` is the reason it failed, or "". */
const connect = async (input: {
  readonly name: string;
  readonly nodes: readonly RemoteNodeRecord[];
  readonly ssh: Pick<ReturnType<typeof fakeSsh>, "layer">;
}) => {
  const { local, opened } = registry(input.nodes);
  const failure = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const connector = makeRemoteNodeConnector({
          local,
          name: input.name,
          scope: yield* Effect.scope,
          ssh: input.ssh.layer,
        });
        return yield* connector({}).pipe(
          Effect.match({
            onFailure: (error) =>
              error instanceof Error ? error.message : String(error),
            onSuccess: () => "",
          }),
        );
      }),
    ).pipe(Effect.provide(NodeCrypto.layer)),
  );
  return { failure, opened };
};

void test("a name that no registered Node has reaches no host, not even by prefix", async () => {
  const ssh = fakeSsh([["ubuntu@node-a", { kind: "ready", version: VERSION }]]);
  const failures = await Promise.all(
    ["node", "node-a-2", "ghost"].map(async (name) => {
      const { failure } = await connect({
        name,
        nodes: [registeredNode("node-a")],
        ssh,
      });
      return failure;
    }),
  );
  assert.deepEqual(
    failures.map((failure) => failure.includes("no Node has this name")),
    [true, true, true],
  );
  assert.deepEqual(ssh.spawned, []);
});

void test("a Node that is not ready is refused before ssh runs, and nothing falls back to this machine", async () => {
  const ssh = fakeSsh([["ubuntu@a", { kind: "ready", version: VERSION }]]);
  const { failure, opened } = await connect({
    name: "a",
    nodes: [registeredNode("a", { state: "install_failed" })],
    ssh,
  });
  assert.match(
    failure,
    /install_failed, not ready: remove it with 'maia node remove a'\./u,
  );
  assert.deepEqual(ssh.spawned, []);
  assert.equal(opened.count, 1);
});

void test("the named Node alone is reached, through its recorded bridge", async () => {
  const ssh = fakeSsh([
    ["ubuntu@a", { kind: "ready", version: VERSION }],
    ["ubuntu@b", { kind: "ready", version: VERSION }],
  ]);
  const { failure } = await connect({
    name: "b",
    nodes: [registeredNode("a"), registeredNode("b")],
    ssh,
  });
  assert.equal(failure, "");
  assert.deepEqual(
    ssh.spawned.map((spawn) => [spawn.host, spawn.script]),
    [["ubuntu@b", "exec '/home/u/.maia/profiles/default/bridge'"]],
  );
});

void test("a host whose key ssh refuses fails closed with a fixed reason, never what ssh printed", async () => {
  const ssh = fakeSsh([
    [
      "ubuntu@a",
      {
        kind: "refuse",
        stderr:
          "token=sk-live-SECRET123 /home/maia/.ssh/id_ed25519_private\nHost key verification failed.",
      },
    ],
  ]);
  const { failure } = await connect({
    name: "a",
    nodes: [registeredNode("a")],
    ssh,
  });
  assert.match(failure, /The host key is not trusted\./u);
  assert.doesNotMatch(failure, /could not be started/u);
  assert.equal(
    /SECRET123|\/home\/maia|token=|Host key verification/u.test(failure),
    false,
  );
});

void test("an ssh that cannot start fails closed with a fixed reason, never the command line", async () => {
  const { failure } = await connect({
    name: "a",
    nodes: [registeredNode("a")],
    ssh: missingSsh(),
  });
  assert.match(failure, /ssh could not be started\./u);
  assert.equal(
    /NotFound|ChildProcess|BatchMode|ubuntu@a|\/home\/u/u.test(failure),
    false,
    failure,
  );
});

/** One `node.status` request through `operations`. */
const status = (operations: CliNodeOperations) =>
  operations.runNodeClientOperation((client, options) =>
    client.status(options),
  );

void test("over one bridge, a coordinator's request carries the coordinator mark (maia --node a mcp) and an operator's carries none", async () => {
  const ssh = fakeSsh([["ubuntu@a", { kind: "ready", version: VERSION }]]);
  const { local } = registry([registeredNode("a")]);
  const answered = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const node = makeCliNodeOperations({
          connector: makeRemoteNodeConnector({
            local,
            name: "a",
            scope: yield* Effect.scope,
            ssh: ssh.layer,
          }),
          remote: true,
        });
        const coordinator = yield* status(node.asCoordinator());
        const operator = yield* status(node);
        return [coordinator.ok, operator.ok];
      }),
    ).pipe(Effect.provide(NodeCrypto.layer)),
  );
  assert.deepEqual(answered, [true, true]);
  assert.equal(ssh.spawned.length, 1);
  assert.deepEqual(
    ssh.frames.map((frame) => frame.principal),
    ["coordinator", undefined],
  );
});

const shell = {
  correlationId: "attach_cli",
  operationId: "session.attach",
  protocolVersion: "maia.protocol/v1alpha1",
  schemaVersion: "maia.node-api/v1",
  streamId: "stream_cli",
} as const;

const attached = (epoch: string, mode: "replay" | "snapshot" = "replay") => ({
  ...shell,
  data: { epoch, mode, sessionId: "session_cli" },
  kind: "attached",
  terminal: false,
});

/** One assistant message per sequence, each a started and completed record pair. */
const message = (epoch: string, sequence: number): SessionStreamRecord[] => {
  const base = {
    epoch,
    recordedAt: "2026-10-02T10:00:00.000Z",
    schemaVersion: "maia.session-stream/v1",
    sessionId: "session_cli",
    turnId: "turn_01",
  } as const;
  const item = {
    kind: "message",
    role: "assistant",
    text: `line ${String(sequence)}`,
  } as const;
  return [
    {
      ...base,
      item: { ...item, text: "" },
      itemId: `item_${String(sequence)}`,
      sequence: sequence * 2 - 1,
      type: "item.started",
    },
    {
      ...base,
      item,
      itemId: `item_${String(sequence)}`,
      sequence: sequence * 2,
      status: "completed",
      type: "item.completed",
    },
  ];
};

const records = (epoch: string, ...sequences: number[]) => ({
  ...shell,
  data: { records: sequences.flatMap((sequence) => message(epoch, sequence)) },
  kind: "records",
  terminal: false,
});

const synchronized = (sequence: number) => ({
  ...shell,
  data: { openItems: [], sequence },
  kind: "synchronized",
  terminal: false,
});

type Subscribed = { readonly after?: unknown; readonly sessionId: string };

/** The scripts, one per subscribe in order; later subscribes get an empty, completed stream. */
const scripted = (scripts: readonly AttachScript[]) => {
  const subscribes: Subscribed[] = [];
  const attach: NonNullable<Extract<FakeHost, { kind: "ready" }>["attach"]> = (
    parameters,
  ) => {
    subscribes.push(parameters);
    return scripts[subscribes.length - 1] ?? { end: "completed", frames: [] };
  };
  return { attach, subscribes };
};

const READY = { kind: "ready", version: "0.1.0" } as const;

/** Runs `maia session attach` against a registered Node reached over a fake ssh bridge. */
const attachOver = async (
  host: FakeHost,
  argv: readonly string[] = ["--no-follow"],
) => {
  const ssh = fakeSsh([["ubuntu@alpha", host]]);
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  };
  const code = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { local } = registry([registeredNode("alpha")]);
        const node = makeCliNodeOperations({
          connector: makeRemoteNodeConnector({
            local,
            name: "alpha",
            scope: yield* Effect.scope,
            ssh: ssh.layer,
          }),
          discoveryOptions: {},
          remote: true,
        });
        const dependencies = scriptedDependencies(absentNodeConnector, {
          attachSession: makeAttachClient(node).attachSession,
        });
        const exit = yield* Effect.promise(() =>
          makeTestCli(dependencies)(
            ["session", "attach", "session_cli", ...argv],
            "0.0.0",
            io,
          ),
        );
        // The bridge's writer sends the unsubscribe before its scope closes.
        yield* Effect.forEach(
          Array.from({ length: 20 }),
          () => Effect.yieldNow,
          { discard: true },
        );
        return exit;
      }),
    ),
  );
  return { code, ssh, stderr: stderr.join(""), stdout: stdout.join("") };
};

const lines = (stdout: string): string[] =>
  stdout.split("\n").filter((line) => line.startsWith("assistant> "));

void test("session attach over the bridge streams the Node's items in order and unsubscribes when it stops", async () => {
  const { attach, subscribes } = scripted([
    {
      frames: [
        attached("epoch_a", "snapshot"),
        records("epoch_a", 1, 2, 3),
        synchronized(6),
      ],
    },
  ]);
  const run = await attachOver({
    ...READY,
    attach,
  });
  assert.equal(run.code, 0);
  assert.deepEqual(lines(run.stdout), [
    "assistant> line 1",
    "assistant> line 2",
    "assistant> line 3",
  ]);
  assert.deepEqual(subscribes, [{ sessionId: "session_cli" }]);
  assert.deepEqual(
    run.ssh.streamFrames.map((frame) => frame.type),
    ["subscribe", "unsubscribe"],
  );
});

void test("session attach resubscribes after the link drops, from its cursor, and shows every item once", async () => {
  const { attach, subscribes } = scripted([
    { drop: true, frames: [attached("epoch_a"), records("epoch_a", 1, 2)] },
    {
      frames: [attached("epoch_a"), records("epoch_a", 3, 4), synchronized(8)],
    },
  ]);
  const run = await attachOver({
    ...READY,
    attach,
  });
  assert.equal(run.code, 0);
  assert.deepEqual(lines(run.stdout), [
    "assistant> line 1",
    "assistant> line 2",
    "assistant> line 3",
    "assistant> line 4",
  ]);
  assert.deepEqual(subscribes, [
    { sessionId: "session_cli" },
    { after: { epoch: "epoch_a", sequence: 4 }, sessionId: "session_cli" },
  ]);
  assert.equal(
    run.ssh.spawned.length,
    2,
    "the second attach opened a new bridge",
  );
});

void test("session attach resumes from its cursor after the bridge ends a slow reader's stream as lost", async () => {
  const { attach, subscribes } = scripted([
    { end: "lost", frames: [attached("epoch_a"), records("epoch_a", 1, 2)] },
    {
      frames: [attached("epoch_a"), records("epoch_a", 3), synchronized(6)],
    },
  ]);
  const run = await attachOver({
    ...READY,
    attach,
  });
  assert.equal(run.code, 0);
  assert.deepEqual(lines(run.stdout), [
    "assistant> line 1",
    "assistant> line 2",
    "assistant> line 3",
  ]);
  assert.deepEqual(subscribes[1], {
    after: { epoch: "epoch_a", sequence: 4 },
    sessionId: "session_cli",
  });
  assert.equal(run.ssh.spawned.length, 1, "the bridge stayed up");
});

void test("session attach follows a Node restart into a new epoch: its snapshot shows once, with no item twice within an epoch", async () => {
  const { attach, subscribes } = scripted([
    { drop: true, frames: [attached("epoch_a"), records("epoch_a", 1, 2)] },
    {
      frames: [
        attached("epoch_b", "snapshot"),
        records("epoch_b", 1, 2, 3),
        synchronized(6),
      ],
    },
  ]);
  const run = await attachOver({
    ...READY,
    attach,
  });
  assert.equal(run.code, 0);
  // The new epoch redelivers its snapshot, as the renderer does for a local attach.
  assert.deepEqual(lines(run.stdout), [
    "assistant> line 1",
    "assistant> line 2",
    "assistant> line 1",
    "assistant> line 2",
    "assistant> line 3",
  ]);
  assert.deepEqual(subscribes[1], {
    after: { epoch: "epoch_a", sequence: 4 },
    sessionId: "session_cli",
  });
});

void test("session attach exits 64 when the bridge refuses a subscribe as an older bridge does, and stays quiet about it as a stream", async () => {
  const { attach, subscribes } = scripted([]);
  const run = await attachOver({ ...READY, attach, refusesSubscribe: true });
  assert.equal(run.code, 64);
  assert.match(run.stderr, /not implemented/u);
  assert.match(run.stderr, /Update the Node/u);
  assert.deepEqual(subscribes, []);
  assert.equal(run.ssh.spawned.length, 1, "it does not retry the refusal");
});

void test("a coordinator's attach carries the coordinator mark, so the bridge ends it role_denied, and no unmarked subscribe leaves its client", async () => {
  const ssh = fakeSsh([["ubuntu@a", { kind: "ready", version: VERSION }]]);
  const { local } = registry([registeredNode("a")]);
  const failure = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const node = makeCliNodeOperations({
          connector: makeRemoteNodeConnector({
            local,
            name: "a",
            scope: yield* Effect.scope,
            ssh: ssh.layer,
          }),
          remote: true,
        });
        const opened = yield* makeAttachClient(
          node.asCoordinator(),
        ).attachSession({ sessionId: "session_cli" });
        assert.ok(opened.ok);
        return yield* Stream.runCollect(opened.value).pipe(Effect.flip);
      }),
    ).pipe(Effect.provide(NodeCrypto.layer)),
  );
  assert.ok(failure instanceof Error && "remoteError" in failure);
  assert.deepEqual(failure.remoteError, {
    code: "role_denied",
    message: "The bridge could not serve the Session stream.",
    retryable: false,
  });
  assert.deepEqual(
    ssh.streamFrames.map((frame) => [
      frame.type,
      frame.type === "subscribe" ? frame.principal : undefined,
    ]),
    [["subscribe", "coordinator"]],
  );
});

void test("session attach over a connection without a Session stream, as a paired Node's is, refuses as unavailable over pairing, not as a stopped Node", async () => {
  const requests: unknown[] = [];
  const node = makeCliNodeOperations({
    connector: scriptedConnector(
      scriptedConnection(
        scriptedTransport(() => ({ ok: true, result: {} }), requests),
      ),
    ),
    remote: true,
  });
  const opened = await Effect.runPromise(
    makeAttachClient(node)
      .attachSession({ sessionId: "session_cli" })
      .pipe(Effect.provide(NodeCrypto.layer)),
  );
  assert.ok(!opened.ok);
  assert.equal(opened.error.code, "command_not_implemented");
  assert.equal(opened.error.retryable, false);
  assert.match(opened.error.message, /unavailable over Node pairing/u);
  assert.deepEqual(requests, []);
});

void test("session attach ends at once with the code of a final refusal, never as an unreachable Node after six attempts", async () => {
  const refusals: readonly (readonly [string, number])[] = [
    ["role_denied", 77],
    ["resource_not_found", 66],
    ["stream_unsupported", 64],
  ];
  const outcomes = await Promise.all(
    refusals.map(async ([endCode, exit]) => {
      const { attach, subscribes } = scripted([{ endCode, frames: [] }]);
      const run = await attachOver({ ...READY, attach }, []);
      return { exit, run, subscribes };
    }),
  );
  assert.deepEqual(
    outcomes.map(({ run }) => run.code),
    outcomes.map(({ exit }) => exit),
  );
  assert.deepEqual(
    outcomes.map(({ subscribes }) => subscribes.length),
    [1, 1, 1],
  );
});

/**
 * A remote Node's gate, as a role table may set it: `node.status` serves
 * anyone, and any other request refuses the coordinator; the person's own
 * request finds no such Session.
 */
const gate = ({ envelope: { payload }, principal }: BridgeRequestFrame) => {
  if (
    typeof payload === "object" &&
    payload !== null &&
    "method" in payload &&
    payload.method === "node.status"
  )
    return { ok: true, result: NODE_STATUS };
  const [code, message] =
    principal === "coordinator"
      ? ["role_denied", "Not for a coordinator here."]
      : ["resource_not_found", "No such Session."];
  return { error: { code, message, retryable: false }, ok: false };
};

void test("a coordinator tool call on a remote Node (routed by maia mcp) carries the coordinator mark on every frame, so that Node's gate decides it", async () => {
  const ssh = fakeSsh([
    ["ubuntu@a", { answer: gate, kind: "ready", version: VERSION }],
  ]);
  const { local } = registry([registeredNode("a")]);
  const answered = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { callCoordinatorTool } = makeMcpClient(
          makeCliNodeOperations({
            connector: makeRemoteNodeConnector({
              local,
              name: "a",
              scope: yield* Effect.scope,
              ssh: ssh.layer,
            }),
            remote: true,
          }),
        );
        const shown = yield* callCoordinatorTool("node.status", {});
        const started = yield* callCoordinatorTool("session.start", {
          commandId: "start-1",
          expectedRevision: "1",
          sessionId: `session_${"b".repeat(32)}`,
        });
        return [shown, started].map((result) =>
          result.ok ? "ok" : result.error.code,
        );
      }),
    ).pipe(Effect.provide(NodeCrypto.layer)),
  );
  assert.deepEqual(answered, ["ok", "role_denied"]);
  assert.deepEqual(
    ssh.frames.map((frame) => frame.principal),
    ["coordinator", "coordinator"],
  );
});

type ToolCall = McpCliDependencies["callCoordinatorTool"];

/** This machine's Node, which answers at once. */
const here: ToolCall = () => Effect.succeed({ ok: true, value: {} });

const codeOf = (result: CliNodeResult<unknown>) =>
  result.ok ? "ok" : result.error.code;

/** A Node whose bridge greets after 15 s, and `maia mcp`'s coordinator tool call to it. */
const slowNode = (scope: Scope.Scope, waiting: Latch.Latch) => {
  const ssh = fakeSsh([
    [
      "ubuntu@slow",
      {
        kind: "ready",
        late: { after: "15 seconds", waiting },
        version: VERSION,
      },
    ],
  ]);
  const { local } = registry([registeredNode("slow")]);
  const { callCoordinatorTool } = makeMcpClient(
    makeCliNodeOperations({
      connector: makeRemoteNodeConnector({
        local,
        name: "slow",
        scope,
        ssh: ssh.layer,
      }),
      remote: true,
    }),
  );
  return { call: callCoordinatorTool, ssh };
};

/** Runs `call` until the slow bridge waits to greet, then moves the clock by `elapsed`. */
const once = <TValue, TError, TNeeds>(
  waiting: Latch.Latch,
  call: Effect.Effect<TValue, TError, TNeeds>,
  elapsed: Duration.Input,
) =>
  Effect.gen(function* () {
    yield* waiting.close;
    const running = yield* Effect.forkChild(call);
    yield* waiting.await;
    yield* TestClock.adjust(elapsed);
    return yield* Fiber.join(running);
  });

void test("a Node that greets after the fleet's 12 s deadline keeps no ssh: each fleet call answers node_unavailable and closes its bridge, and a direct call still reuses one", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const waiting = yield* Latch.make();
        const { call, ssh } = slowNode(yield* Effect.scope, waiting);
        const nodes: readonly FleetNode<ToolCall>[] = [
          { node: "local", reach: here },
          { node: "slow", reach: call },
        ];
        const fleetCall = Effect.map(
          once(
            waiting,
            askEveryNode(nodes, (reach) => reach("node.status", {})),
            "12 seconds",
          ),
          (answers) => [
            ...answers.map(({ result }) => codeOf(result)),
            ssh.running(),
          ],
        );
        const fleetCalls = [yield* fleetCall, yield* fleetCall];
        const direct = [
          yield* once(waiting, call("node.status", {}), "15 seconds"),
          yield* call("node.status", {}),
        ].map(codeOf);
        assert.deepEqual(fleetCalls, [
          ["ok", "node_unavailable", 0],
          ["ok", "node_unavailable", 0],
        ]);
        assert.deepEqual(direct, ["ok", "ok"]);
        assert.deepEqual([ssh.spawned.length, ssh.running()], [3, 1]);
      }),
    ).pipe(Effect.provide(NodeCrypto.layer), Effect.provide(TestClock.layer())),
  ));

/** A connector to a Node that greets at once, over a fake ssh that counts its processes. */
const promptNode = (scope: Scope.Scope) => {
  const ssh = fakeSsh([["ubuntu@a", { kind: "ready", version: VERSION }]]);
  const { local } = registry([registeredNode("a")]);
  const connector = makeRemoteNodeConnector({
    local,
    name: "a",
    scope,
    ssh: ssh.layer,
  });
  return { connector, ssh };
};

type Interrupted = {
  /** Whether the open had finished before the interrupt reached it. */
  readonly finished: boolean;
  /** The ssh processes alive after the interrupt and one more open. */
  readonly running: number;
  readonly spawned: number;
};

/**
 * Interrupts a first open after `turns` turns of the scheduler, then opens
 * again. The open yields after every third step, so some turn falls between
 * the greeting and the cache, as a busy runtime may yield there. (With a
 * budget of one or two steps, Effect 4.0.0 can lose a wakeup.)
 */
const interruptAfter = (turns: number) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { connector, ssh } = promptNode(yield* Effect.scope);
      const opening = yield* Effect.forkChild(
        connector({}).pipe(
          Effect.provideService(Scheduler.MaxOpsBeforeYield, 3),
        ),
      );
      yield* Effect.forEach(
        Array.from({ length: turns }),
        () => Effect.yieldNow,
        {
          discard: true,
        },
      );
      const finished = opening.pollUnsafe() !== undefined;
      yield* Fiber.interrupt(opening);
      yield* connector({});
      return { finished, running: ssh.running(), spawned: ssh.spawned.length };
    }),
  );

/** The open finishes by about turn 140; a sweep that reaches this limit fails instead of running on. */
const MAX_TURNS = 500;

/** Each interrupt point in turn, until the open finishes before its interrupt. */
const everyInterrupt = (
  turns = 0,
  seen: readonly Interrupted[] = [],
): Effect.Effect<
  readonly Interrupted[],
  unknown,
  SecureRandom.SecureRandom
> => {
  if (turns === MAX_TURNS)
    return Effect.die(
      new Error(`No open finished within ${String(MAX_TURNS)} turns.`),
    );
  return Effect.flatMap(interruptAfter(turns), (outcome) =>
    outcome.finished
      ? Effect.succeed([...seen, outcome])
      : everyInterrupt(turns + 1, [...seen, outcome]),
  );
};

void test(
  "an open interrupted at any step, between the greeting and the cache included, leaves one ssh after the next open",
  { timeout: 60_000 },
  async () => {
    const outcomes = await Effect.runPromise(
      everyInterrupt().pipe(Effect.provide(NodeCrypto.layer)),
    );
    assert.deepEqual(
      outcomes.filter(({ running }) => running !== 1),
      [],
    );
    assert.deepEqual(
      [...new Set(outcomes.map(({ spawned }) => spawned))].toSorted(),
      [1, 2],
    );
  },
);

void test("two calls on a cold connector share one open: one ssh serves both", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { connector, ssh } = promptNode(yield* Effect.scope);
        const both = yield* Effect.all([connector({}), connector({})], {
          concurrency: 2,
        });
        assert.equal(both.length, 2);
        assert.deepEqual([ssh.spawned.length, ssh.running()], [1, 1]);
      }),
    ).pipe(Effect.provide(NodeCrypto.layer)),
  ));

/** Calls until the connector opens a new bridge, as it does once it sees the old one closed. */
const reopen = (
  { connector, ssh }: ReturnType<typeof promptNode>,
  tries = 50,
): Effect.Effect<void, unknown, SecureRandom.SecureRandom> =>
  Effect.suspend(() => {
    const before = ssh.spawned.length;
    const attempt = (
      left: number,
    ): Effect.Effect<void, unknown, SecureRandom.SecureRandom> =>
      Effect.flatMap(connector({}), () => {
        if (ssh.spawned.length > before) return Effect.void;
        return left === 0
          ? Effect.die(new Error("The connector never reopened."))
          : Effect.andThen(Effect.yieldNow, attempt(left - 1));
      });
    return attempt(tries);
  });

void test("a reopen after a bridge closes, or after a malformed frame, ends the old ssh with its writer and reader", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const node = promptNode(yield* Effect.scope);
        yield* node.connector({});
        yield* Effect.forEach(
          ["end", "malformed", "end"] as const,
          (how) => Effect.andThen(node.ssh.hangUp(how), reopen(node)),
          { discard: true },
        );
        assert.deepEqual(
          [node.ssh.spawned.length, node.ssh.alive()],
          [4, { processes: 1, readers: 1, writers: 1 }],
        );
      }),
    ).pipe(Effect.provide(NodeCrypto.layer)),
  ));

// A hang guard, never the assertion: the fake ssh exits at once.
const HANG_GUARD_MS = 30_000;

/**
 * An `ssh` whose ProxyJump hop would prompt: it records whether it leads its
 * own process group and whether it can open a controlling terminal, then
 * fails as ssh does when it cannot ask.
 */
const promptingSsh = (report: string) =>
  [
    "#!/bin/sh",
    "leader=no",
    '[ "$(ps -o pgid= -p $$ | tr -d " ")" = "$$" ] && leader=yes',
    "terminal=no",
    "(: </dev/tty) 2>/dev/null && terminal=yes",
    `printf 'leader=%s terminal=%s\\n' "$leader" "$terminal" > '${report}'`,
    'echo "Permission denied (publickey,password)." >&2',
    "exit 255",
    "",
  ].join("\n");

void test(
  "the bridge's ssh runs detached: its own process group and no terminal, so a prompting hop fails as ssh",
  { timeout: HANG_GUARD_MS },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "maia-ssh-"));
    const report = join(directory, "report");
    const ssh = join(directory, "ssh");
    await writeFile(ssh, promptingSsh(report));
    await chmod(ssh, 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${directory}:${path ?? ""}`;
    try {
      const failure = await Effect.runPromise(
        Effect.scoped(
          Effect.flatMap(Effect.scope, (scope) =>
            Effect.flip(openRemoteBridge(registeredNode("a"), scope)),
          ),
        ),
      );
      assert.equal(await readFile(report, "utf8"), "leader=yes terminal=no\n");
      assert.equal(failure.remoteError?.code, "node_unavailable");
    } finally {
      process.env.PATH = path;
      await rm(directory, { force: true, recursive: true });
    }
  },
);
