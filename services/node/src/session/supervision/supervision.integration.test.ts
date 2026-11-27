import { readFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import { it } from "@effect/vitest";
import {
  EXECUTOR_IDS,
  localNodeResponseEnvelopeSchema,
  MAIA_PROTOCOL_VERSION,
  projectListResultSchema,
  type ProtocolError,
  type Session,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import {
  cancelRemoteChildren,
  type ChildNodeCalls,
  connectNodeApiEffect,
  linkRemoteChild,
  type ParentNodeCalls,
  reconcileRemoteChildren,
} from "@maiaos/sdk/node/effect";
import { Clock, Effect, Exit, FileSystem, Schedule, Scope } from "effect";
import { expect } from "vitest";

import { readSessionLineage } from "../../session-guard/index.js";
import {
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  interactionTestProfile,
  runInteractionTestCli,
} from "../../testing/built-interaction.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../../testing/fake-executor-node.js";

// D-SPAWN on two whole Nodes (P1-21, P1-19): the parent on Node A, its child
// on Node B, the SDK supervision program and A's own `session.spawn.record`
// handler. B drops twice: stopped, so its port refuses the connection, then
// replaced by a listener that accepts and never answers. Sockets wait on real
// time, so each drop runs the real 12 s fleet ask deadline (24 s of the test);
// the scripted SDK and CLI suites keep the exact-millisecond cases on the test
// clock.

const DEADLINE_MS = 12_000;
/** How far past the deadline a loaded host may record the orphan. */
const LATE_MS = 2500;

type Client = Effect.Success<ReturnType<typeof connect>>;
type Answer<TValue> =
  | { readonly error: ProtocolError; readonly ok: false }
  | { readonly ok: true; readonly value: TValue };

const connect = (root: string) =>
  Effect.map(
    connectNodeApiEffect({
      profile: interactionTestProfile,
      runtimeRootOverride: root,
    }),
    ({ client }) => client,
  );

/**
 * A call's answer as a client reports it: the Node's own refusal, a lost
 * mutation reply as `outcome_unknown`, and anything else as no reply, the
 * way the CLI maps an SDK failure.
 */
const answerOf = <TValue, TRequirements>(
  call: Effect.Effect<TValue, unknown, TRequirements>,
): Effect.Effect<Answer<TValue>, never, TRequirements> =>
  call.pipe(
    Effect.map((value) => ({ ok: true as const, value })),
    Effect.catch((error: unknown) => {
      const failure = error as {
        readonly code?: string;
        readonly message?: string;
        readonly remoteError?: ProtocolError;
        readonly synthetic?: boolean;
      };
      if (failure.remoteError !== undefined && failure.synthetic !== true)
        return Effect.succeed({
          error: failure.remoteError,
          ok: false as const,
        });
      return Effect.succeed({
        error: {
          code:
            failure.code === "outcome_unknown"
              ? "outcome_unknown"
              : "node_unavailable",
          message: failure.message ?? "No reply.",
          retryable: failure.code !== "outcome_unknown",
        },
        ok: false as const,
      });
    }),
  );

let messages = 0;
const options = () => {
  messages += 1;
  return { messageId: `message_two_nodes_${String(messages)}` };
};

const parentCalls = (client: Client): ParentNodeCalls<never> => ({
  record: (parameters) =>
    answerOf(
      client.call(
        "session.spawn.record",
        { ...parameters, commandId: `command_record_${String(messages)}` },
        options(),
      ),
    ),
  showSession: (sessionId) =>
    answerOf(client.showSession({ sessionId }, options())),
});

/** The child's Node, each call stamped with the milliseconds since `since`. */
const childCalls = (
  client: Client,
  asked: number[],
  since: number,
): ChildNodeCalls<never> => {
  const stamp = Effect.flatMap(Clock.currentTimeMillis, (now) =>
    Effect.sync(() => asked.push(now - since)),
  );
  return {
    showSession: (sessionId) =>
      Effect.andThen(
        stamp,
        answerOf(client.showSession({ sessionId }, options())),
      ),
    stopSession: ({ expectedRevision, sessionId }) =>
      answerOf(
        client.stopSession(
          {
            commandId: `command_stop_${String(messages)}`,
            expectedRevision,
            sessionId,
          },
          options(),
        ),
      ),
  };
};

const locationOf = (root: string) =>
  resolveCurrentLocalNodeProfileLocation({
    profile: interactionTestProfile,
    runtimeRootOverride: root,
  });

const withDatabase = <TValue>(
  root: string,
  use: (database: DatabaseSync) => TValue,
): TValue => {
  const database = new DatabaseSync(
    join(locationOf(root).runtimeDirectory, "maia.sqlite"),
  );
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    return use(database);
  } finally {
    database.close();
  }
};

const sql = <TValue>(root: string, query: string, ...values: string[]) =>
  withDatabase(
    root,
    (database) => database.prepare(query).all(...values) as TValue[],
  );

/** One request to a Node's API as raw JSON, past the SDK's own parameter check, with the person's token. */
const raw = (
  node: { readonly origin: string; readonly root: string },
  payload: { readonly method: string; readonly parameters: object },
) =>
  Effect.promise(async () => {
    messages += 1;
    const token = readFileSync(locationOf(node.root).credentialPath, "utf8");
    const response = await fetch(`${node.origin}/api/v1/operations`, {
      body: JSON.stringify({
        kind: "request",
        messageId: `message_raw_${String(messages)}`,
        payload,
        protocolVersion: MAIA_PROTOCOL_VERSION,
      }),
      headers: [
        ["authorization", `Bearer ${token.trim()}`],
        ["content-type", "application/json"],
      ],
      method: "POST",
    });
    return localNodeResponseEnvelopeSchema.parse(await response.json()).payload;
  });

/** What a refused request may not leave on the destination: a Session, a delegation, a receipt or an event. */
const written = (root: string) =>
  [
    "sessions",
    "session_delegations",
    "session_spawns",
    "command_receipts",
    "domain_events",
  ].map(
    (table) =>
      sql<{ readonly n: number }>(root, `SELECT count(*) AS n FROM ${table}`)[0]
        ?.n,
  );

/** A Node in its own scope, so the test stops it and starts it again on the same state. */
const startNode = (root: string) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const { endpoint } = yield* Scope.provide(
      startFakeExecutorNode(root),
      scope,
    );
    return {
      origin: endpoint.origin,
      port: Number(new URL(endpoint.origin).port),
      stop: Scope.close(scope, Exit.void),
    };
  });

/** A listener on a stopped Node's port that accepts every connection and never answers. */
const silentOn = (port: number) =>
  Effect.acquireRelease(
    Effect.callback<() => void>((resume) => {
      const sockets = new Set<Socket>();
      const server = createServer((socket) => sockets.add(socket));
      server.listen(port, "127.0.0.1", () => {
        resume(
          Effect.succeed(() => {
            sockets.forEach((socket) => socket.destroy());
            server.close();
          }),
        );
      });
    }),
    (close) => Effect.sync(close),
  );

const cliOn = (root: string, argv: readonly string[]) =>
  Effect.map(runInteractionTestCli(root, argv), interactionCliResult);

const workspaceOf = (root: string) =>
  Effect.gen(function* () {
    const [project] = projectListResultSchema.parse(
      yield* cliOn(root, ["project", "list"]),
    ).items;
    const [workspace] = workspaceListResultSchema.parse(
      yield* cliOn(root, ["workspace", "list", "--project", project?.id ?? ""]),
    ).items;
    return workspace?.id ?? "";
  });

/** A parent Session on A and its child, spawned on B and linked on A as `maia session spawn --to-node worker` does. */
const spawnLinked = (
  a: { readonly client: Client; readonly workspaceId: string },
  b: {
    readonly client: Client;
    readonly root: string;
    readonly workspaceId: string;
  },
  label: string,
) =>
  Effect.gen(function* () {
    const created = yield* a.client.createSession(
      {
        commandId: `command_parent_${label}`,
        executor: EXECUTOR_IDS.codex,
        expectedRevision: "0",
        workspaceId: a.workspaceId,
      },
      options(),
    );
    const parentId = created.session.id;
    const { method: _method, ...minted } = yield* b.client.call(
      "session.spawn.preview",
      {
        commandId: `command_spawn_${label}`,
        executor: EXECUTOR_IDS.codex,
        parent: {
          children: { live: 0, total: 0 },
          depth: 0,
          role: "worker",
          sessionId: parentId,
        },
        workspaceId: b.workspaceId,
      },
      options(),
    );
    const spawned = yield* b.client.call(
      "session.spawn.confirm",
      minted,
      options(),
    );
    const childId = spawned.session.id;
    expect(
      withDatabase(b.root, (database) => readSessionLineage(database, childId))
        .role,
    ).toBe("worker");
    const linked = yield* linkRemoteChild(parentCalls(a.client), {
      childSessionId: childId,
      node: "worker",
      parentSessionId: parentId,
    });
    expect(linked.ok).toBe(true);
    return { childId, parentId };
  });

/** Cancels the parent's children while B does not answer, and checks the orphan mark A recorded. */
const cancelDropped = (
  a: { readonly client: Client; readonly root: string },
  b: Client,
  link: { readonly childId: string; readonly parentId: string },
) =>
  Effect.gen(function* () {
    const asked: number[] = [];
    const since = yield* Clock.currentTimeMillis;
    const done = yield* cancelRemoteChildren(
      parentCalls(a.client),
      () => childCalls(b, asked, since),
      link.parentId,
    );
    const took = (yield* Clock.currentTimeMillis) - since;
    if (!done.ok) return yield* Effect.die("The parent's Node refused.");
    expect(done.value.map(({ outcome }) => outcome)).toEqual(["orphaned"]);
    expect(took).toBeGreaterThanOrEqual(DEADLINE_MS);
    expect(took).toBeLessThan(DEADLINE_MS + LATE_MS);
    expect(asked.every((at) => at < DEADLINE_MS)).toBe(true);
    const shown = yield* a.client.showSession(
      { sessionId: link.parentId },
      options(),
    );
    const [mark] = shown.remoteChildren ?? [];
    expect(mark).toMatchObject({
      node: "worker",
      sessionId: link.childId,
      state: "orphaned",
    });
    const orphanedAfter = Date.parse(mark?.orphanedAt ?? "") - since;
    expect(orphanedAfter).toBeGreaterThanOrEqual(DEADLINE_MS);
    expect(orphanedAfter).toBeLessThan(DEADLINE_MS + LATE_MS);
    expect(
      sql<{ readonly type: string }>(
        a.root,
        "SELECT event_type AS type FROM domain_events WHERE aggregate_type = 'session-child' AND aggregate_id = ? ORDER BY aggregate_sequence",
        link.childId,
      ).map(({ type }) => type),
    ).toEqual(["session.child.linked", "session.child.orphaned"]);
    expect(
      sql(
        a.root,
        "SELECT receipt_id FROM command_receipts WHERE method = 'session.spawn.record' AND target_id = ?",
        link.childId,
      ),
    ).toHaveLength(2);
    return asked;
  });

const stopsOf = (root: string, childId: string) =>
  sql(
    root,
    "SELECT receipt_id FROM command_receipts WHERE method = 'session.stop' AND target_id = ?",
    childId,
  ).length;

const stateOn = (client: Client, sessionId: string) =>
  Effect.map(
    client.showSession({ sessionId }, options()),
    ({ session }): Session["state"] => session.state,
  );

/** B is back: reconciliation applies the pending cancel once and clears the mark. */
const reconcileBack = (
  a: { readonly client: Client },
  b: { readonly client: Client; readonly root: string },
  link: { readonly childId: string; readonly parentId: string },
) =>
  Effect.gen(function* () {
    expect(stopsOf(b.root, link.childId)).toBe(0);
    expect(yield* stateOn(b.client, link.childId)).not.toBe("stopped");
    const reconciled = yield* reconcileRemoteChildren(
      parentCalls(a.client),
      () => childCalls(b.client, [], 0),
      link.parentId,
    );
    expect(reconciled).toEqual({
      ok: true,
      value: [
        {
          node: "worker",
          outcome: "reconciled",
          sessionId: link.childId,
          state: "stopped",
        },
      ],
    });
    expect(stopsOf(b.root, link.childId)).toBe(1);
    const again = yield* reconcileRemoteChildren(
      parentCalls(a.client),
      () => childCalls(b.client, [], 0),
      link.parentId,
    );
    expect(again).toEqual({ ok: true, value: [] });
    expect(stopsOf(b.root, link.childId)).toBe(1);
  });

/**
 * A spawn may not ask the destination for a role or a budget: its preview and
 * its confirmation refuse every grant key the spawn schema lacks and write
 * nothing. The parent claim names a role to count the parent's caps, not to grant one.
 */
const refusesWiderKeys = (
  a: { readonly client: Client; readonly workspaceId: string },
  b: {
    readonly client: Client;
    readonly origin: string;
    readonly root: string;
    readonly workspaceId: string;
  },
) =>
  Effect.gen(function* () {
    const parent = yield* a.client.createSession(
      {
        commandId: "command_parent_keys",
        executor: EXECUTOR_IDS.codex,
        expectedRevision: "0",
        workspaceId: a.workspaceId,
      },
      options(),
    );
    const ask = {
      commandId: "command_spawn_keys",
      executor: EXECUTOR_IDS.codex,
      parent: {
        children: { live: 0, total: 0 },
        depth: 0,
        role: "worker",
        sessionId: parent.session.id,
      },
      workspaceId: b.workspaceId,
    };
    // The destination admits the same raw request without a wider key, so each refusal below is the key's.
    const admitted = yield* raw(b, {
      method: "session.spawn.preview",
      parameters: ask,
    });
    if (!admitted.ok) return yield* Effect.die(admitted.error.message);
    const { method: _method, ...minted } = admitted.result as {
      readonly method: string;
    };
    const before = written(b.root);
    const wider = [
      { role: "orchestrator" },
      { budget: { limit: 5, unit: "turns" } },
      { caps: { concurrency: 8, depth: 8, fanOut: 64 } },
    ];
    const answers = yield* Effect.forEach(
      [
        ...wider.map((key) => ({
          method: "session.spawn.preview",
          parameters: { ...ask, ...key },
        })),
        {
          method: "session.spawn.preview",
          parameters: { ...ask, parent: { ...ask.parent, role: "manager" } },
        },
        ...wider.map((key) => ({
          method: "session.spawn.confirm",
          parameters: { ...minted, ...key },
        })),
      ],
      (payload) => raw(b, payload),
    );
    expect(
      answers.map((answer) => (answer.ok ? "ok" : answer.error.code)),
    ).toEqual(Array.from({ length: 7 }).fill("frame_invalid"));
    expect(written(b.root)).toEqual(before);
    const confirmed = yield* raw(b, {
      method: "session.spawn.confirm",
      parameters: minted,
    });
    expect(confirmed.ok).toBe(true);
  });

const setUp = (root: string) =>
  Effect.gen(function* () {
    const started = yield* startNode(root);
    yield* setUpAsPerson(root);
    return {
      ...started,
      client: yield* connect(root),
      root,
      workspaceId: yield* workspaceOf(root),
    };
  });

it.live.skipIf(process.platform !== "linux")(
  "a child whose Node is stopped, then silent, is orphaned on its parent's Node at the 12 s deadline, never counted stopped, and reconciled with one cancel once that Node is back (D-SPAWN)",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const roots = yield* Effect.all(
        ["maia-supervise-a-", "maia-supervise-b-"].map((prefix) =>
          fs.makeTempDirectoryScoped({ directory: "/tmp", prefix }),
        ),
      );
      const [rootA = "", rootB = ""] = roots;
      const a = yield* setUp(rootA);
      const first = yield* setUp(rootB);
      yield* refusesWiderKeys(a, { ...first, root: rootB });
      const refused = yield* spawnLinked(a, first, "refused");
      const silent = yield* spawnLinked(a, first, "silent");

      // Drop 1: B stopped, its port refuses every connection.
      yield* first.stop;
      const retries = yield* cancelDropped(a, first.client, refused);
      expect(retries.length).toBeGreaterThanOrEqual(6);

      // Drop 2: a listener on B's port accepts and never answers.
      const close = yield* silentOn(first.port);
      // Each ask waits out the SDK's per-request bound before the next one.
      const hung = yield* cancelDropped(a, first.client, silent);
      expect(hung.length).toBeGreaterThanOrEqual(2);
      expect(
        hung.slice(1).every((at, index) => at - (hung[index] ?? 0) >= 4000),
      ).toBe(true);
      yield* Effect.sync(close);

      // B is back on the same state: one cancel each, and no second one.
      const back = yield* startNode(rootB);
      const b = { client: yield* connect(rootB), root: rootB };
      yield* reconcileBack(a, b, refused);
      yield* reconcileBack(a, b, silent);
      yield* back.stop;
    }).pipe(
      Effect.scoped,
      Effect.provide([interactionTestPlatform, NodeCrypto.layer]),
    ),
  180_000,
);

// The built CLI on one started Node (D-375): a parent's cancel asks every
// child that has not ended on the parent's own Node, a never-started one
// included. And what bounds a resume no client supervises.

const held = (root: string, sessionId: string) => {
  const [row] = sql<{ readonly revision: number; readonly state: string }>(
    root,
    "SELECT state, revision FROM sessions WHERE session_id = ?",
    sessionId,
  );
  return { revision: String(row?.revision), state: row?.state };
};

const idOf = (result: unknown): string =>
  String(Reflect.get(result as object, "sessionId"));

/** A Node with a parent Session the built CLI created on it. */
const withParent = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({
      directory: "/tmp",
      prefix,
    });
    yield* startFakeExecutorNode(root);
    yield* setUpAsPerson(root);
    const workspaceId = yield* workspaceOf(root);
    const parentId = idOf(
      yield* cliOn(root, [
        "session",
        "create",
        "--harness",
        EXECUTOR_IDS.codex,
        "--workspace",
        workspaceId,
      ]),
    );
    return { parentId, root, workspaceId };
  });

const spawnOn = (
  {
    parentId,
    root,
    workspaceId,
  }: Effect.Success<ReturnType<typeof withParent>>,
  commandId: string,
) =>
  Effect.map(
    cliOn(root, [
      "session",
      "spawn",
      parentId,
      "--harness",
      EXECUTOR_IDS.codex,
      "--workspace",
      workspaceId,
      "--command-id",
      commandId,
      "--yes",
    ]),
    idOf,
  );

/** Starts a Session and waits until its Node reports it running. */
const startAndRun = (root: string, sessionId: string) =>
  Effect.gen(function* () {
    yield* cliOn(root, [
      "session",
      "start",
      sessionId,
      "--expected-revision",
      held(root, sessionId).revision,
    ]);
    yield* Effect.sync(() => held(root, sessionId).state).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("100 millis"),
        times: 100,
        until: (state) => state === "running",
      }),
    );
  });

/** A resume sent straight to the Node, with no client supervision; its refusal code, or the state it answered. */
const rawResume = (
  root: string,
  sessionId: string,
  parent?: { readonly sessionId: string },
) =>
  Effect.gen(function* () {
    const client = yield* connect(root);
    const answer = yield* answerOf(
      client.resumeSession(
        {
          commandId: `command_raw_resume_${String(messages)}`,
          expectedRevision: held(root, sessionId).revision,
          sessionId,
          ...(parent === undefined
            ? {}
            : { parent: { ...parent, children: { live: 0, total: 0 } } }),
        },
        options(),
      ),
    );
    return answer.ok ? answer.value.session.state : answer.error.code;
  });

it.live.skipIf(process.platform !== "linux")(
  "a resume sent straight to the child's Node skips the client's wait for reconciliation and is still bounded by that Node: it refuses no claim and another parent's, and admits the parent's (D-236, D-336)",
  () =>
    Effect.gen(function* () {
      const node = yield* withParent("maia-raw-resume-");
      const { parentId, root } = node;
      const child = yield* spawnOn(node, "spawn_raw");
      yield* startAndRun(root, child);
      yield* cliOn(root, [
        "session",
        "stop",
        child,
        "--expected-revision",
        held(root, child).revision,
      ]);
      expect(held(root, child).state).toBe("stopped");

      expect(yield* rawResume(root, child)).toBe("storage_conflict");
      expect(yield* rawResume(root, child, { sessionId: child })).toBe(
        "storage_conflict",
      );
      expect(held(root, child).state).toBe("stopped");
      // The Node holds no orphan mark, so the parent's claim is all it asks.
      const resumed = yield* rawResume(root, child, { sessionId: parentId });
      expect(["failed", "stopped", "storage_conflict"]).not.toContain(resumed);
      expect(held(root, child).state).not.toBe("stopped");
    }).pipe(
      Effect.scoped,
      Effect.provide([interactionTestPlatform, NodeCrypto.layer]),
    ),
  120_000,
);

it.live.skipIf(process.platform !== "linux")(
  "the built CLI's `session stop --children` stops a never-started child on the parent's own Node, and a start can no longer run it (D-375)",
  () =>
    Effect.gen(function* () {
      const node = yield* withParent("maia-children-");
      const { parentId, root } = node;
      const idle = yield* spawnOn(node, "spawn_idle");
      const running = yield* spawnOn(node, "spawn_run");
      yield* startAndRun(root, running);
      expect([held(root, idle).state, held(root, running).state]).toEqual([
        "idle",
        "running",
      ]);

      const stopped = yield* cliOn(root, [
        "session",
        "stop",
        parentId,
        "--expected-revision",
        held(root, parentId).revision,
        "--children",
      ]);
      const children = Reflect.get(stopped as object, "children") as {
        readonly sessionId: string;
        readonly state: string;
      }[];
      expect(
        children
          .map(({ sessionId, state }) => `${sessionId} ${state}`)
          .toSorted(),
      ).toEqual([`${idle} stopped`, `${running} stopped`].toSorted());
      expect([idle, running].map((id) => held(root, id).state)).toEqual([
        "stopped",
        "stopped",
      ]);
      expect([idle, running].map((id) => stopsOf(root, id))).toEqual([1, 1]);

      // The stop is final: no start runs the child under its stopped parent.
      const restarted = yield* runInteractionTestCli(root, [
        "session",
        "start",
        idle,
        "--expected-revision",
        held(root, idle).revision,
      ]);
      expect(interactionCliError(restarted)).toBe("storage_conflict");
      expect(held(root, idle).state).toBe("stopped");
    }).pipe(
      Effect.scoped,
      Effect.provide([interactionTestPlatform, NodeCrypto.layer]),
    ),
  120_000,
);
