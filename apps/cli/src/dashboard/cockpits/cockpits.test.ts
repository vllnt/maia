import assert from "node:assert/strict";
import test from "node:test";

import {
  type CockpitError,
  mutate,
  read,
  ReadAdmission,
} from "@maiaos/client-core/cockpit";
import {
  LOCAL_NODE,
  makeNodeRegistry,
  NODE_AUTH,
  NODE_CONNECTING,
} from "@maiaos/client-core/node-registry";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import { makeRemoteNodeConnector } from "../../remote-node/index.js";
import { runWithCliServices } from "../../testing/cli.js";
import { fakeSsh, missingSsh } from "../../testing/fake-ssh.js";
import { registeredNode } from "../../testing/remote-node.js";
import {
  effectTransport,
  type ScriptedAnswer,
  scriptedConnection,
  stepTo,
} from "../../testing/scripted-node.js";

import {
  dashboardCockpits,
  type NodeCockpit,
  openNodeCockpit,
  READS_IN_FLIGHT,
} from "./cockpits.js";

const AT = "2026-10-02T10:00:00.000Z";
const DIGEST = `sha256:${"c".repeat(64)}`;

const APPROVAL = {
  approvalId: "approval_1",
  commandId: "command_1",
  decision: "approve",
  requestDigest: DIGEST,
} as const;

/** What the Node answers each method the tests send. */
const RESULTS = new Map<string, unknown>([
  [
    "approval.respond",
    {
      approval: {
        approvalId: "approval_1",
        createdAt: AT,
        executor: "codex-cli",
        expiresAt: "2026-10-02T10:10:00.000Z",
        forSessionOffered: false,
        kind: "command",
        requestDigest: DIGEST,
        resolution: { actorId: "operator_local", resolvedAt: AT },
        revision: "2",
        schemaVersion: "maia.approval/v1",
        sessionId: "session_1",
        status: "approved",
        summary: "Run pnpm test",
        turnId: "turn_1",
        workspaceId: "workspace_1",
      },
      commandId: "command_1",
      delivery: "new",
      method: "approval.respond",
      receipt: {
        actorId: "operator_local",
        aggregateRevision: "2",
        commandId: "command_1",
        createdAt: AT,
        eventCursor: "1",
        method: "approval.respond",
        receiptId: "receipt_command_1",
        schemaVersion: 1,
        state: "succeeded",
        target: { id: "approval_1", type: "approval" },
        updatedAt: AT,
      },
    },
  ],
  ["container.index.list", { items: [], method: "container.index.list" }],
  ["session.list", { attention: [], items: [], method: "session.list" }],
  [
    "session.observe",
    {
      items: [],
      method: "session.observe",
      observedAt: AT,
      stallAfterSeconds: 180,
    },
  ],
]);

const SATURATED: ScriptedAnswer = {
  error: {
    code: "saturated",
    message: "The Node is full.",
    retryable: true,
    saturation: "admission",
  },
  ok: false,
};

const methodOf = (payload: unknown): string =>
  String(
    typeof payload === "object" && payload !== null
      ? Reflect.get(payload, "method")
      : undefined,
  );

/** One request as the Node received it, with the reads then in flight. */
type Received = { readonly method: string; readonly reads: number };

/**
 * A Node that answers each method after `delay(method)` on the test clock and
 * runs at most `slots` requests at once, refusing more as saturated. It counts
 * the reads in flight at the SDK client's transport.
 */
const busyNode = (input: {
  readonly delay: (method: string) => Duration.Input;
  /** Answers that replace the defaults, read at each request. */
  readonly results?: ReadonlyMap<string, unknown>;
  readonly slots?: number;
}) =>
  Effect.map(Effect.context(), (context) => {
    const flight = { peakReads: 0, reads: 0, running: 0 };
    const received: Received[] = [];
    const answer = (payload: unknown): Effect.Effect<ScriptedAnswer> => {
      const method = methodOf(payload);
      const isRead = method !== "approval.respond";
      received.push({ method, reads: flight.reads });
      if (flight.running >= (input.slots ?? Number.POSITIVE_INFINITY))
        return Effect.succeed(SATURATED);
      return Effect.acquireUseRelease(
        Effect.sync(() => {
          flight.running += 1;
          if (!isRead) return;
          flight.reads += 1;
          flight.peakReads = Math.max(flight.peakReads, flight.reads);
        }),
        () =>
          Effect.as(Effect.sleep(input.delay(method)), {
            ok: true,
            result: input.results?.get(method) ?? RESULTS.get(method),
          }),
        () =>
          Effect.sync(() => {
            flight.running -= 1;
            if (isRead) flight.reads -= 1;
          }),
      );
    };
    return {
      connection: scriptedConnection(effectTransport(context, answer)),
      flight,
      received,
    };
  });

type BusyNode = Effect.Success<ReturnType<typeof busyNode>>;

const openLocal = (node: BusyNode) =>
  Effect.gen(function* () {
    const registry = yield* makeNodeRegistry([LOCAL_NODE]);
    const opened = yield* openNodeCockpit(registry, LOCAL_NODE, () =>
      Effect.succeed(node.connection),
    );
    return { opened, registry };
  });

/** A read of the Node through its cockpit's admission, as a Session view sends one. */
const listRead = ({ admit, client }: NodeCockpit) =>
  read("session.list", (options) =>
    client.listSessions({ afterCursor: "0", limit: 1 }, options),
  ).pipe(Effect.provideService(ReadAdmission, admit));

const approve = ({ client }: NodeCockpit) =>
  mutate("approval.respond", (options) =>
    client.respondToApproval(APPROVAL, options),
  );

const onTestClock = <TValue, TError>(
  program: Effect.Effect<
    TValue,
    TError,
    Scope.Scope | SecureRandom.SecureRandom
  >,
) => Effect.scoped(program).pipe(Effect.provide(TestClock.layer()));

void test("a Node's reads, its cockpit's own included, never exceed its limit in flight at the SDK client", () =>
  runWithCliServices(
    onTestClock(
      Effect.gen(function* () {
        const node = yield* busyNode({ delay: () => "2 seconds" });
        const { opened } = yield* openLocal(node);
        const reads = yield* Effect.forEach(Array.from({ length: 10 }), () =>
          Effect.forkChild(listRead(opened)),
        );
        yield* stepTo(30_000);
        // Each read succeeds, also those that waited longer than the deadline.
        yield* Fiber.joinAll(reads);
        assert.ok(node.flight.peakReads <= READS_IN_FLIGHT);
      }),
    ),
  ));

void test("an approval is sent while the Node's reads hold every permit", () =>
  runWithCliServices(
    onTestClock(
      Effect.gen(function* () {
        const node = yield* busyNode({
          delay: (method) =>
            method === "approval.respond" ? "1 second" : "5 seconds",
        });
        const { opened } = yield* openLocal(node);
        const reads = yield* Effect.forEach(Array.from({ length: 6 }), () =>
          Effect.forkChild(listRead(opened)),
        );
        yield* stepTo(100);
        const approval = yield* Effect.forkChild(approve(opened));
        yield* stepTo(1200);
        const sent = node.received.find(
          ({ method }) => method === "approval.respond",
        );
        assert.equal(sent?.reads, READS_IN_FLIGHT);
        assert.equal(approval.pollUnsafe()?._tag, "Success");
        assert.ok(reads.every((fiber) => fiber.pollUnsafe() === undefined));
      }),
    ),
  ));

/** How an approval ended: success, not sent, or else its reason. */
const outcomeOf = (exit: Exit.Exit<unknown, CockpitError>): string => {
  if (Exit.isSuccess(exit)) return "success";
  const error = Exit.findErrorOption(exit);
  if (error._tag === "None") return "defect";
  const { code, reason } = error.value;
  return reason === "refused" && code === "saturated" ? "not sent" : reason;
};

/** Three slow reads and one approval on a Node of `slots` request slots. */
const contend = (readFor: Duration.Input, slots: number) =>
  onTestClock(
    Effect.gen(function* () {
      const node = yield* busyNode({
        delay: (method) =>
          method === "approval.respond" ? "1 second" : readFor,
        slots,
      });
      const { opened } = yield* openLocal(node);
      const reads = yield* Effect.forEach([1, 2, 3], () =>
        Effect.forkChild(listRead(opened)),
      );
      const approval = yield* Effect.forkChild(Effect.exit(approve(opened)));
      yield* stepTo(20_000);
      yield* Fiber.joinAll(reads);
      return outcomeOf(yield* Fiber.join(approval));
    }),
  );

void test("three slow reads and one approval end as success or not sent, never outcome_unknown", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const outcomes = yield* Effect.all([
        contend("1 second", 3),
        contend("5 seconds", 3),
        contend("5 seconds", 4),
      ]);
      assert.ok(
        outcomes.every(
          (outcome) => outcome === "success" || outcome === "not sent",
        ),
        outcomes.join(", "),
      );
    }),
  ));

void test("reads waiting past the deadline for a permit never mark their Node unreachable", () =>
  runWithCliServices(
    onTestClock(
      Effect.gen(function* () {
        const node = yield* busyNode({ delay: () => "100 millis" });
        const { opened, registry } = yield* openLocal(node);
        const loads = () =>
          node.received.filter(
            ({ method }) => method === "container.index.list",
          ).length;
        yield* stepTo(2000);
        assert.equal((yield* opened.cockpit.current).status, "ready");
        const loaded = loads();

        // Other reads hold every permit for 20 s: the cockpit's runtime reads
        // at 10 s and 20 s and its reload at 15 s wait past their deadline.
        yield* Effect.forEach(
          Array.from({ length: READS_IN_FLIGHT }),
          () => Effect.forkScoped(opened.admit(Effect.sleep("20 seconds"))),
          { discard: true },
        );
        // Every 100 ms from 2.1 s to 25 s.
        const health = yield* Effect.forEach(
          Array.from({ length: 230 }, (_, index) => 2100 + index * 100),
          (at) =>
            Effect.gen(function* () {
              yield* stepTo(at);
              if (at === 21_000) assert.equal(loads(), loaded);
              return (yield* registry.nodes).map((view) => view.health);
            }),
        );
        assert.equal(health.flat().includes("unreachable"), false);
        assert.ok(loads() > loaded);
        const state = yield* opened.cockpit.current;
        assert.deepEqual([state.status, state.stale], ["ready", false]);
        assert.equal((yield* registry.nodes)[0]?.health, "ready");
      }),
    ),
  ));

/** Every value a stream emits, recorded as the test goes. */
const emitted = <TValue>(stream: Stream.Stream<TValue>) =>
  Effect.gen(function* () {
    const values: TValue[] = [];
    yield* Effect.forkScoped(
      Stream.runForEach(stream, (value) =>
        Effect.sync(() => {
          values.push(value);
        }),
      ),
    );
    return values;
  });

/** The Node rejects a token that changed after the connection opened. */
const STALE_TOKEN: ScriptedAnswer = {
  error: {
    code: "authentication_failed",
    message: "The token is not valid.",
    retryable: false,
  },
  ok: false,
};

void test("a credential the Node rejects on a held connection marks it connecting, never auth, and the next call opens a new one", () =>
  runWithCliServices(
    onTestClock(
      Effect.gen(function* () {
        const stale = scriptedConnection(
          effectTransport(yield* Effect.context(), () =>
            Effect.succeed(STALE_TOKEN),
          ),
        );
        const fresh = yield* busyNode({ delay: () => "100 millis" });
        const opens = { count: 0 };
        const registry = yield* makeNodeRegistry([LOCAL_NODE]);
        const views = yield* emitted(registry.watch);
        const opened = yield* openNodeCockpit(registry, LOCAL_NODE, () =>
          Effect.sync(() => {
            opens.count += 1;
            return opens.count === 1 ? stale : fresh.connection;
          }),
        );
        yield* stepTo(1000);
        const next = yield* Effect.forkChild(listRead(opened));
        yield* stepTo(2000);
        yield* Fiber.join(next);

        const failures = new Set(
          views.flat().map(({ lastFailure }) => lastFailure),
        );
        assert.ok(failures.has(NODE_CONNECTING));
        assert.equal(failures.has(NODE_AUTH), false);
        assert.equal(opens.count, 2);
        assert.ok(
          fresh.received.some(({ method }) => method === "session.list"),
        );
      }),
    ),
  ));

void test("the local Node's cockpit opens at once, a ready remote Node gets one, and one not ready gets its reason", () =>
  runWithCliServices(
    onTestClock(
      Effect.gen(function* () {
        const listed = new Map<string, unknown>([
          [
            "node.remote.list",
            {
              method: "node.remote.list",
              nodes: [
                registeredNode("a"),
                registeredNode("b", { state: "install_failed" }),
              ],
            },
          ],
        ]);
        const local = yield* busyNode({
          delay: () => "100 millis",
          results: listed,
        });
        const remote = yield* busyNode({ delay: () => "100 millis" });
        const opened: string[] = [];
        const dashboard = yield* dashboardCockpits({
          local: () => Effect.succeed(local.connection),
          options: {},
          remote: (name) => () =>
            Effect.sync(() => {
              opened.push(name);
              return remote.connection;
            }),
        });
        const states = yield* emitted(dashboard.states);
        const nodes = yield* emitted(dashboard.nodes);
        const combined = yield* emitted(dashboard.combined);
        yield* stepTo(5000);

        assert.deepEqual(opened, ["a"]);
        assert.deepEqual(
          states.at(-1)?.map(({ node, state }) => [node.nodeId, state.status]),
          [
            ["local", "ready"],
            ["remote:a", "ready"],
          ],
        );
        assert.deepEqual(
          nodes
            .at(-1)
            ?.map(({ health, lastFailure, nodeId }) => [
              nodeId,
              health,
              lastFailure,
            ]),
          [
            ["local", "ready", undefined],
            ["remote:a", "ready", undefined],
            ["remote:b", "unreachable", "It is install_failed, not ready."],
          ],
        );
        assert.equal(combined.at(-1)?.status, "ready");

        // The next list, read a minute later, no longer has `a`.
        listed.set("node.remote.list", {
          method: "node.remote.list",
          nodes: [registeredNode("b", { state: "install_failed" })],
        });
        yield* stepTo(65_000);
        assert.deepEqual(
          states.at(-1)?.map(({ node }) => node.nodeId),
          ["local"],
        );
        assert.deepEqual(
          nodes.at(-1)?.map(({ nodeId }) => nodeId),
          ["local", "remote:b"],
        );
      }),
    ),
  ));

void test("a remote Node whose bridge stops answering gets a new bridge process, and the old one ends", () =>
  runWithCliServices(
    onTestClock(
      Effect.gen(function* () {
        const local = yield* busyNode({
          delay: () => "100 millis",
          results: new Map([
            [
              "node.remote.list",
              { method: "node.remote.list", nodes: [registeredNode("a")] },
            ],
          ]),
        });
        // The bridge greets as the Node, then never answers a request.
        const ssh = fakeSsh([
          ["ubuntu@a", { kind: "ready", version: "0.1.0-nightly.20261023.1" }],
        ]);
        const connectLocal = () => Effect.succeed(local.connection);
        yield* dashboardCockpits({
          local: connectLocal,
          options: {},
          remote: (name, scope) =>
            makeRemoteNodeConnector({
              local: connectLocal,
              name,
              scope,
              ssh: ssh.layer,
            }),
        });
        yield* stepTo(1000);
        assert.deepEqual([ssh.spawned.length, ssh.running()], [1, 1]);

        yield* stepTo(60_000);
        assert.ok(ssh.spawned.length >= 2, String(ssh.spawned.length));
        assert.deepEqual([ssh.running(), ssh.peak()], [1, 1]);
      }),
    ),
  ));

/** Two ready remote Nodes, `a` last updated at `updatedAt`. */
const listOf = (updatedAt: string) => ({
  method: "node.remote.list",
  nodes: [registeredNode("a", { updatedAt }), registeredNode("b")],
});

void test("a list read again that differs only in a Node's updatedAt keeps every remote connection", () =>
  runWithCliServices(
    onTestClock(
      Effect.gen(function* () {
        const listed = new Map<string, unknown>([
          ["node.remote.list", listOf("2026-10-02T12:00:00.000Z")],
        ]);
        const local = yield* busyNode({
          delay: () => "100 millis",
          results: listed,
        });
        const remote = yield* busyNode({ delay: () => "100 millis" });
        const opened: string[] = [];
        yield* dashboardCockpits({
          local: () => Effect.succeed(local.connection),
          options: {},
          remote: (name) => () =>
            Effect.sync(() => {
              opened.push(name);
              return remote.connection;
            }),
        });
        yield* stepTo(5000);
        assert.deepEqual(opened.toSorted(), ["a", "b"]);

        // The list a minute later records a newer update of `a` alone.
        listed.set("node.remote.list", listOf("2026-10-03T12:00:00.000Z"));
        yield* stepTo(65_000);
        assert.deepEqual(opened.toSorted(), ["a", "b"]);
      }),
    ),
  ));

void test("a Node registered again under the same name and host with another profile or launcher gets a new connection", () =>
  runWithCliServices(
    onTestClock(
      Effect.gen(function* () {
        const listed = new Map<string, unknown>([
          [
            "node.remote.list",
            { method: "node.remote.list", nodes: [registeredNode("a")] },
          ],
        ]);
        const local = yield* busyNode({
          delay: () => "100 millis",
          results: listed,
        });
        const remote = yield* busyNode({ delay: () => "100 millis" });
        const opened: string[] = [];
        yield* dashboardCockpits({
          local: () => Effect.succeed(local.connection),
          options: {},
          remote: (name) => () =>
            Effect.sync(() => {
              opened.push(name);
              return remote.connection;
            }),
        });
        yield* stepTo(5000);
        assert.deepEqual(opened, ["a"]);

        listed.set("node.remote.list", {
          method: "node.remote.list",
          nodes: [
            registeredNode("a", {
              launcherPath: "/home/u/.maia/profiles/lab/bridge",
              profile: "lab",
            }),
          ],
        });
        yield* stepTo(65_000);
        assert.deepEqual(opened, ["a", "a"]);
      }),
    ),
  ));

void test("a Node whose ssh cannot start shows a fixed reason on the cockpit, never the command line", () =>
  runWithCliServices(
    onTestClock(
      Effect.gen(function* () {
        const local = yield* busyNode({
          delay: () => "100 millis",
          results: new Map([
            [
              "node.remote.list",
              { method: "node.remote.list", nodes: [registeredNode("a")] },
            ],
          ]),
        });
        const ssh = missingSsh();
        const connectLocal = () => Effect.succeed(local.connection);
        const dashboard = yield* dashboardCockpits({
          local: connectLocal,
          options: {},
          remote: (name, scope) =>
            makeRemoteNodeConnector({
              local: connectLocal,
              name,
              scope,
              ssh: ssh.layer,
            }),
        });
        const nodes = yield* emitted(dashboard.nodes);
        yield* stepTo(5000);

        const detail = nodes
          .at(-1)
          ?.find(({ nodeId }) => nodeId === "remote:a")?.lastFailure;
        assert.match(detail ?? "", /ssh could not be started\./u);
        assert.equal(
          /NotFound|ChildProcess|BatchMode|ubuntu@a|\/home\/u/u.test(
            detail ?? "",
          ),
          false,
          detail,
        );
      }),
    ),
  ));
