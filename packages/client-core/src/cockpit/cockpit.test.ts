import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError, type NodeChange } from "@maiaos/sdk";
import { Effect, Layer, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";

import {
  makeNodeRegistry,
  NODE_CONNECTING,
  remoteNodeEntry,
} from "../node-registry/index.js";
import { NodeChanges, PresentationError } from "../presentation/index.js";
import { makeFakeNode } from "../testing/fake-node.js";
import { scriptedClient } from "../testing/scripted-client.js";

import { CockpitError } from "./client.js";
import { type CockpitState, makeCockpit } from "./cockpit.js";

const fixture = {
  projectsPerWorkspace: 2,
  sessionsPerProject: 3,
  workspaces: 3,
};

const changesLayer = (queue: Queue.Queue<NodeChange>) =>
  Layer.succeed(NodeChanges, {
    watch: (instanceId) => {
      assert.equal(instanceId, "instance_one");
      return Stream.fromQueue(queue);
    },
  });

/** Lets forked fibers and resolved SDK promises run under the TestClock. */
const settle = Effect.forEach(
  Array.from({ length: 20 }),
  () =>
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          setImmediate(resolve);
        }),
    ).pipe(Effect.andThen(Effect.yieldNow)),
  { discard: true },
);

const ready = (cockpit: { readonly current: Effect.Effect<CockpitState> }) =>
  Effect.gen(function* () {
    yield* settle;
    const state = yield* cockpit.current;
    assert.equal(state.status, "ready");
    return state;
  });

const setup = (limits?: {
  projects: number;
  sessions: number;
  workspaces: number;
}) =>
  Effect.gen(function* () {
    const node = makeFakeNode(fixture);
    const queue = yield* Queue.unbounded<NodeChange>();
    const registry = yield* makeNodeRegistry();
    const cockpit = yield* makeCockpit({
      client: node.client,
      instance: Effect.succeed("instance_one"),
      ...(limits === undefined ? {} : { limits }),
      nodeId: "local",
      registry,
    }).pipe(Effect.provide(changesLayer(queue)));
    return { cockpit, node, queue, registry };
  });

void test("one bounded load indexes every Workspace, Project and Session with the Node's attention", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { cockpit, node, registry } = yield* setup();
        const state = yield* ready(cockpit);
        assert.equal(state.index.workspaces.size, 3);
        assert.equal(state.index.projects.size, 6);
        assert.equal(state.index.sessions.size, 18);
        assert.equal(state.index.coverage, "complete");
        // Projects 0 and 5 seed one failed Session each.
        assert.deepEqual(
          state.attention.map((item) => [item.sessionId, item.reason]),
          [
            ["session_0_0", "failed"],
            ["session_5_0", "failed"],
          ],
        );
        // One whole-Node page, never a read per Project.
        assert.equal(
          node.calls.filter((call) => call === "session.list").length,
          1,
        );
        assert.equal((yield* registry.nodes)[0]?.health, "ready");
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));

void test("committed changes trigger targeted reads, never a per-Project reload", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { cockpit, node, queue } = yield* setup();
        yield* ready(cockpit);
        const listsBefore = node.calls.filter(
          (call) => call === "session.list",
        ).length;
        const target = node.sessions.get("session_1_1");
        assert.ok(target);
        node.sessions.set(target.id, {
          ...target,
          revision: "4",
          state: "waiting-approval",
        });
        // A stale revision and a repeat in one burst cost one read.
        yield* Queue.offerAll(queue, [
          {
            aggregateTypes: ["session"],
            changed: [{ id: target.id, revision: "4", type: "session" }],
            kind: "records",
          },
          {
            aggregateTypes: ["session"],
            changed: [{ id: target.id, revision: "4", type: "session" }],
            kind: "records",
          },
          {
            aggregateTypes: ["session"],
            changed: [{ id: "session_2_2", revision: "3", type: "session" }],
            kind: "records",
          },
        ]);
        yield* settle;
        yield* TestClock.adjust("200 millis");
        yield* settle;
        const state = yield* cockpit.current;
        assert.equal(state.attention[0]?.sessionId, "session_1_1");
        assert.equal(state.attention[0]?.reason, "approval_pending");
        assert.equal(
          node.calls.filter((call) => call === "session.show").length,
          1,
        );
        assert.equal(
          node.calls.filter((call) => call === "session.list").length,
          listsBefore,
        );
        yield* Queue.offer(queue, { kind: "resync" });
        yield* settle;
        yield* TestClock.adjust("200 millis");
        yield* settle;
        assert.equal(
          node.calls.filter((call) => call === "session.list").length,
          listsBefore * 2,
        );
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));

void test("limits mark the copy truncated instead of presenting it as complete", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { cockpit } = yield* setup({
          projects: 4,
          sessions: 100,
          workspaces: 100,
        });
        const state = yield* ready(cockpit);
        assert.equal(state.index.coverage, "truncated");
        assert.equal(state.index.projects.size, 4);
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));

void test("runtime health is read once per interval for the whole Node", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { cockpit, node } = yield* setup();
        node.observe.set("session_3_2", {
          activity: {
            declinedRequests: 0,
            eventCount: 4,
            idleMilliseconds: 200_000,
          },
          health: "stalled",
          runtime: "codex-cli",
          runtimeThreadId: "thread_one",
          startedAt: "2026-10-02T09:00:00.000Z",
        });
        yield* ready(cockpit);
        assert.equal(
          (yield* cockpit.current).attention.some(
            (item) => item.reason === "stalled",
          ),
          true,
        );
        const observed = node.calls.filter(
          (call) => call === "session.observe",
        ).length;
        yield* TestClock.adjust("10 seconds");
        yield* settle;
        assert.equal(
          node.calls.filter((call) => call === "session.observe").length,
          observed + 1,
        );
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));

void test("an uncertain stop is reconciled with the same command, never a second stop", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { cockpit, node } = yield* setup();
        yield* ready(cockpit);
        const request = yield* cockpit.prepareLifecycle("stop", "session_2_1");
        assert.equal(request.expectedRevision, "3");
        node.failNext("session.stop", "outcome_unknown");
        const unknown = yield* Effect.flip(cockpit.lifecycle(request));
        assert.equal(unknown.reason, "outcome_unknown");
        const stopped = yield* cockpit.lifecycle(request);
        assert.equal(stopped.delivery, "new");
        assert.equal(stopped.session.state, "stopped");
        const again = yield* cockpit.lifecycle(request);
        assert.equal(again.delivery, "duplicate");
        assert.equal(again.receipt.commandId, request.commandId);
        const shown = (yield* cockpit.current).index.sessions.get(
          "session_2_1",
        );
        assert.equal(shown?.state, "stopped");
        node.failNext("session.stop", "saturated");
        const refused = yield* Effect.flip(
          cockpit.lifecycle(
            yield* cockpit.prepareLifecycle("stop", "session_2_2"),
          ),
        );
        assert.deepEqual(
          [refused.reason, refused.code],
          ["refused", "saturated"],
        );
        const missing = yield* Effect.flip(
          cockpit.prepareLifecycle("stop", "session_none"),
        );
        assert.equal(missing.reason, "invalid");
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));

void test("resume and archive run at the shown revision and update the index", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { cockpit, node } = yield* setup();
        yield* ready(cockpit);
        const stop = yield* cockpit.prepareLifecycle("stop", "session_2_1");
        yield* cockpit.lifecycle(stop);
        const resume = yield* cockpit.prepareLifecycle("resume", "session_2_1");
        assert.deepEqual(
          [resume.action, resume.expectedRevision],
          ["resume", "4"],
        );
        const resumed = yield* cockpit.lifecycle(resume);
        assert.equal(resumed.session.state, "running");
        const archive = yield* cockpit.prepareLifecycle(
          "archive",
          "session_2_1",
        );
        const archived = yield* cockpit.lifecycle(archive);
        assert.equal(archived.receipt.method, "session.archive");
        assert.equal(archived.session.state, "stopped");
        assert.equal(
          (yield* cockpit.current).index.sessions.get("session_2_1")?.revision,
          archived.session.revision,
        );
        assert.deepEqual(
          node.calls.filter((call) =>
            ["session.archive", "session.resume", "session.stop"].includes(
              call,
            ),
          ),
          ["session.stop", "session.resume", "session.archive"],
        );
        const stale = yield* Effect.flip(
          cockpit.lifecycle({ ...archive, commandId: "command_stale" }),
        );
        assert.equal(stale.reason, "refused");
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));

void test("closing the scope stops the feed and the runtime reads", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { node, observed } = yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* setup();
          yield* ready(context.cockpit);
          return {
            node: context.node,
            observed: context.node.calls.filter(
              (call) => call === "session.observe",
            ).length,
          };
        }),
      );
      yield* TestClock.adjust("1 minute");
      yield* settle;
      assert.equal(
        node.calls.filter((call) => call === "session.observe").length,
        observed,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("the feed re-reads the Node instance after a failed first status read", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const node = makeFakeNode(fixture);
        const queue = yield* Queue.unbounded<NodeChange>();
        const reads = { count: 0 };
        const instance = Effect.suspend(() => {
          reads.count += 1;
          return reads.count === 1
            ? Effect.fail(
                new CockpitError({
                  message: "down",
                  operation: "node.status",
                  reason: "offline",
                }),
              )
            : Effect.succeed("instance_one");
        });
        const cockpit = yield* makeCockpit({
          client: node.client,
          instance,
          nodeId: "local",
          registry: yield* makeNodeRegistry(),
        }).pipe(Effect.provide(changesLayer(queue)));
        yield* ready(cockpit);
        yield* TestClock.adjust("3 seconds");
        yield* settle;
        assert.equal(reads.count, 2);
        const target = node.sessions.get("session_0_1");
        assert.ok(target);
        node.sessions.set(target.id, {
          ...target,
          revision: "9",
          state: "failed",
        });
        yield* Queue.offer(queue, {
          aggregateTypes: ["session"],
          changed: [{ id: target.id, revision: "9", type: "session" }],
          kind: "records",
        });
        yield* settle;
        yield* TestClock.adjust("200 millis");
        yield* settle;
        assert.equal(
          (yield* cockpit.current).index.sessions.get(target.id)?.state,
          "failed",
        );
        // A reload that reads an older copy never rolls the row back.
        node.sessions.set(target.id, {
          ...target,
          revision: "4",
          state: "idle",
        });
        yield* cockpit.reload;
        assert.equal(
          (yield* cockpit.current).index.sessions.get(target.id)?.revision,
          "9",
        );
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));

void test("a watch the Node ended is replaced by one on the instance the Node now reports", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const reads = { count: 0 };
        const watched: string[] = [];
        const cockpit = yield* makeCockpit({
          client: makeFakeNode(fixture).client,
          instance: Effect.sync(() => {
            reads.count += 1;
            return reads.count === 1 ? "instance_one" : "instance_two";
          }),
          nodeId: "local",
          registry: yield* makeNodeRegistry(),
        }).pipe(
          Effect.provide(
            Layer.succeed(NodeChanges, {
              watch: (instanceId) => {
                watched.push(instanceId);
                return instanceId === "instance_one"
                  ? Stream.fail(new PresentationError("offline"))
                  : Stream.never;
              },
            }),
          ),
        );
        yield* ready(cockpit);
        yield* TestClock.adjust("3 seconds");
        yield* settle;
        assert.deepEqual(watched, ["instance_one", "instance_two"]);
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));

void test("a failed whole-Node read keeps the last copy and says so", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { cockpit, node } = yield* setup();
        yield* ready(cockpit);
        node.failNext("session.list", "authorization_failed");
        yield* cockpit.reload;
        const state = yield* cockpit.current;
        assert.deepEqual([state.status, state.error], ["error", "denied"]);
        assert.equal(state.index.sessions.size, 18);
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));

void test("a Node that refuses was still reached; only an unanswered read makes it unreachable", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { cockpit, node, registry } = yield* setup();
        yield* ready(cockpit);
        node.failNext("session.observe", "saturated");
        yield* cockpit.reload;
        assert.equal((yield* registry.nodes)[0]?.health, "ready");
        yield* TestClock.adjust("1 second");
        node.loseNext("session.observe");
        yield* cockpit.reload;
        const [local] = yield* registry.nodes;
        assert.deepEqual(
          [local?.health, local?.lastFailure],
          ["unreachable", "outcome_unknown"],
        );
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));

void test("a remote bridge still opening reads as connecting, not unreachable", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const vps = remoteNodeEntry({
          host: "deploy@vps.example",
          name: "vps",
        });
        const registry = yield* makeNodeRegistry([vps]);
        const client = scriptedClient(() =>
          Effect.fail(
            new MaiaClientError("transport_failure", "Still connecting.", {
              cause: {
                detail: "Connecting to deploy@vps.example over SSH.",
                reason: NODE_CONNECTING,
              },
            }),
          ),
        );
        const cockpit = yield* makeCockpit({
          client,
          instance: Effect.succeed(vps.nodeId),
          nodeId: vps.nodeId,
          registry,
        }).pipe(
          Effect.provide(
            Layer.succeed(NodeChanges, { watch: () => Stream.empty }),
          ),
        );
        yield* settle;
        assert.equal((yield* cockpit.current).status, "error");
        const [node] = yield* registry.nodes;
        assert.deepEqual(
          [node?.health, node?.lastFailure],
          ["connecting", NODE_CONNECTING],
        );
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));
