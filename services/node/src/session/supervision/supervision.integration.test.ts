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
  cancelSubtree,
  connectNodeApiEffect,
  linkRemoteChild,
  reconcileSubtree,
  type SupervisedFleet,
  type SupervisedNodeCalls,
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
// time, so each drop runs the real 12 s fleet ask deadline (36 s of the test);
// the scripted SDK and CLI suites keep the exact-millisecond cases on the test
// clock.

/**
 * The fleet ask deadline of one child: its window opens at the first ask to
 * its Node. The reads before it (the parent on its own Node, the listing of
 * its children on every Node) are not in it, so load there takes none of it.
 */
const DEADLINE_MS = 12_000;
/** How far past the deadline a loaded host may record the orphan. */
const LATE_MS = 2500;
/**
 * How long a pass may take from its start to a child's window, so the reads
 * the window leaves out cannot grow unseen. A port that refuses answers the
 * listing at once: what remains is the pass's own requests to A on a loaded
 * host. 5,000 ms is the SDK's deadline for one request, so a pass with a
 * request that A held until that deadline does not pass the bound. A listener
 * that accepts and never answers holds the listing until its own time limit,
 * the fleet ask deadline at most, so that bound is the deadline plus the
 * tolerance a loaded host gets after it.
 */
const BEFORE_REFUSED_MS = 5000;
const BEFORE_SILENT_MS = DEADLINE_MS + LATE_MS;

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

/** One Node's supervision calls; `asked` takes the time of each read of a Session on it. */
const callsOn = (
  client: Client,
  asked: number[] = [],
): SupervisedNodeCalls<never> => ({
  listChildren: (page) => answerOf(client.listSessions(page, options())),
  record: (parameters) =>
    answerOf(
      client.call(
        "session.spawn.record",
        { ...parameters, commandId: `command_record_${String(messages)}` },
        options(),
      ),
    ),
  showSession: (sessionId) =>
    Effect.andThen(
      Effect.map(Clock.currentTimeMillis, (now) => asked.push(now)),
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
});

/** The two Nodes as a client registered them: A as `local`, B as `worker`; `asked` takes each read of a Session on B. */
const fleetOf = (
  a: Client,
  b: Client,
  asked?: number[],
): SupervisedFleet<never> => {
  const nodes = new Map([
    ["local", callsOn(a)],
    ["worker", callsOn(b, asked)],
  ]);
  return { names: [...nodes.keys()], node: (name) => nodes.get(name) };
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

/**
 * A Node in its own scope, so the test stops it and starts it again on the
 * same state. The test's scope stops a Node the test left running, and does
 * so before it removes that Node's root: a live Node still writes there, and
 * a file that lands during the removal fails it with ENOTEMPTY.
 */
const startNode = (root: string) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const stop = Scope.close(scope, Exit.void);
    yield* Effect.addFinalizer(() => stop);
    const { endpoint } = yield* Scope.provide(
      startFakeExecutorNode(root),
      scope,
    );
    return {
      origin: endpoint.origin,
      port: Number(new URL(endpoint.origin).port),
      stop,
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

/** A started Node as a test spawns on it. */
type Spawning = {
  readonly client: Client;
  readonly root: string;
  readonly workspaceId: string;
};

/** A child on B, the Session on A whose Node recorded it, and the Session a cancel starts from when that is higher up. */
type Link = {
  readonly childId: string;
  readonly parentId: string;
  readonly rootId?: string;
};

const parentOn = (a: Spawning, label: string) =>
  Effect.map(
    a.client.createSession(
      {
        commandId: `command_parent_${label}`,
        executor: EXECUTOR_IDS.codex,
        expectedRevision: "0",
        workspaceId: a.workspaceId,
      },
      options(),
    ),
    ({ session }) => session.id,
  );

/** A child of `parent`, spawned on `node` as `maia session spawn` does; `depth` is the parent's own. */
const childOn = (
  node: Spawning,
  parent: { readonly depth: number; readonly sessionId: string },
  label: string,
) =>
  Effect.gen(function* () {
    const { method: _method, ...minted } = yield* node.client.call(
      "session.spawn.preview",
      {
        commandId: `command_spawn_${label}`,
        executor: EXECUTOR_IDS.codex,
        parent: { children: { live: 0, total: 0 }, role: "worker", ...parent },
        workspaceId: node.workspaceId,
      },
      options(),
    );
    const spawned = yield* node.client.call(
      "session.spawn.confirm",
      minted,
      options(),
    );
    const childId = spawned.session.id;
    expect(
      withDatabase(node.root, (database) =>
        readSessionLineage(database, childId),
      ).role,
    ).toBe("worker");
    return childId;
  });

/** Links a child on B to its parent on A, as `maia session spawn --to-node worker` does. */
const linked = (a: Spawning, link: Link) =>
  Effect.map(
    linkRemoteChild(callsOn(a.client), {
      childSessionId: link.childId,
      node: "worker",
      parentSessionId: link.parentId,
    }),
    (record) => {
      expect(record.ok).toBe(true);
      return link;
    },
  );

/** A parent Session on A and its child, spawned on B and linked on A. */
const spawnLinked = (a: Spawning, b: Spawning, label: string) =>
  Effect.gen(function* () {
    const parentId = yield* parentOn(a, label);
    const childId = yield* childOn(b, { depth: 0, sessionId: parentId }, label);
    return yield* linked(a, { childId, parentId });
  });

/** A Session on A whose child, also on A, has its own child on B, linked on A under that child (D-389). */
const spawnDeep = (a: Spawning, b: Spawning) =>
  Effect.gen(function* () {
    const rootId = yield* parentOn(a, "deep");
    const parentId = yield* childOn(a, { depth: 0, sessionId: rootId }, "deep");
    const childId = yield* childOn(
      b,
      { depth: 1, sessionId: parentId },
      "deep_grandchild",
    );
    return yield* linked(a, { childId, parentId, rootId });
  });

const rootOf = ({ parentId, rootId = parentId }: Link) => ({
  node: "local",
  sessionId: rootId,
});

/** Cancels the subtree while B does not answer, and checks the orphan mark A recorded; the child's window opens within `before` of the pass's start. */
const cancelDropped = (
  a: { readonly client: Client; readonly root: string },
  b: Client,
  { before = BEFORE_REFUSED_MS, ...link }: Link & { readonly before?: number },
) =>
  Effect.gen(function* () {
    const asked: number[] = [];
    const started = yield* Clock.currentTimeMillis;
    const done = yield* cancelSubtree(
      fleetOf(a.client, b, asked),
      rootOf(link),
    );
    const ended = yield* Clock.currentTimeMillis;
    if (!done.ok) return yield* Effect.die("The parent's Node refused.");
    // The pass names B for the listing it never answered and its child as an orphan, and counts nothing on B as stopped.
    expect(
      done.value
        .filter(({ node }) => node === "worker")
        .map((line) =>
          "outcome" in line
            ? [line.outcome, line.sessionId, line.parentSessionId]
            : ["no answer"],
        ),
    ).toEqual([["no answer"], ["orphaned", link.childId, link.parentId]]);
    const [opened = ended] = asked;
    const window = asked.map((at) => at - opened);
    expect(opened - started).toBeLessThan(before);
    expect(ended - opened).toBeGreaterThanOrEqual(DEADLINE_MS);
    expect(ended - opened).toBeLessThan(DEADLINE_MS + LATE_MS);
    expect(window.every((at) => at < DEADLINE_MS)).toBe(true);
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
    const orphanedAfter = Date.parse(mark?.orphanedAt ?? "") - opened;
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
    return { lines: done.value, window };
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

/**
 * B is back: reconciliation applies the pending cancel once and clears the
 * mark. `below` are the orphan's own children on B, which no Node but B
 * knows of: the cancel that never reached B stops them too, once each.
 */
const reconcileBack = (
  a: { readonly client: Client },
  b: { readonly client: Client; readonly root: string },
  { below = [], ...link }: Link & { readonly below?: readonly string[] },
) =>
  Effect.gen(function* () {
    const pending = [link.childId, ...below];
    const stops = () => pending.map((id) => stopsOf(b.root, id));
    expect(stops()).toEqual(pending.map(() => 0));
    expect(yield* stateOn(b.client, link.childId)).not.toBe("stopped");
    const fleet = fleetOf(a.client, b.client);
    const reconciled = yield* reconcileSubtree(fleet, rootOf(link));
    expect(reconciled).toEqual({
      ok: true,
      value: [
        {
          node: "worker",
          outcome: "reconciled",
          parentSessionId: link.parentId,
          sessionId: link.childId,
          state: "stopped",
        },
        ...below.map((sessionId) => ({
          node: "worker",
          outcome: "stopped",
          parentSessionId: link.childId,
          sessionId,
          state: "stopped",
        })),
      ],
    });
    expect(stops()).toEqual(pending.map(() => 1));
    const again = yield* reconcileSubtree(fleet, rootOf(link));
    expect(again).toEqual({ ok: true, value: [] });
    expect(stops()).toEqual(pending.map(() => 1));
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
      // Below the second child, on B alone: no other Node knows of it.
      const under = yield* childOn(
        first,
        { depth: 1, sessionId: silent.childId },
        "under",
      );
      const deep = yield* spawnDeep(a, first);

      // Drop 1: B stopped, its port refuses every connection.
      yield* first.stop;
      const retries = yield* cancelDropped(a, first.client, refused);
      expect(retries.window.length).toBeGreaterThanOrEqual(6);
      // The pass names a grandchild on B under its own parent, as an orphan of that parent (D-389); its parent, on A, stops once.
      const reached = yield* cancelDropped(a, first.client, deep);
      expect(reached.lines.filter(({ node }) => node === "local")).toEqual([
        {
          node: "local",
          outcome: "stopped",
          parentSessionId: deep.rootId,
          sessionId: deep.parentId,
          state: "stopped",
        },
      ]);
      expect(stopsOf(rootA, deep.parentId)).toBe(1);

      // Drop 2: a listener on B's port accepts and never answers.
      const close = yield* silentOn(first.port);
      // Each ask waits out the SDK's per-request bound before the next one.
      const held = { ...silent, before: BEFORE_SILENT_MS };
      const hung = (yield* cancelDropped(a, first.client, held)).window;
      expect(hung.length).toBeGreaterThanOrEqual(2);
      expect(
        hung.slice(1).every((at, index) => at - (hung[index] ?? 0) >= 4000),
      ).toBe(true);
      yield* Effect.sync(close);

      // B is back on the same state: one cancel each, and no second one.
      const back = yield* startNode(rootB);
      const b = { client: yield* connect(rootB), root: rootB };
      yield* reconcileBack(a, b, refused);
      yield* reconcileBack(a, b, { ...silent, below: [under] });
      yield* reconcileBack(a, b, deep);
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

const createOn = (root: string, workspaceId: string) =>
  Effect.map(
    cliOn(root, [
      "session",
      "create",
      "--harness",
      EXECUTOR_IDS.codex,
      "--workspace",
      workspaceId,
    ]),
    idOf,
  );

/** A Node with a parent Session the built CLI created on it. */
const withParent = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({
      directory: "/tmp",
      prefix,
    });
    const { endpoint } = yield* startFakeExecutorNode(root);
    yield* setUpAsPerson(root);
    const workspaceId = yield* workspaceOf(root);
    const parentId = yield* createOn(root, workspaceId);
    return { origin: endpoint.origin, parentId, root, workspaceId };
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

/**
 * Starts a Session and waits until its Node reports it running; the start
 * returns at once, so the wait stays within this poll, not the CLI's.
 */
const startAndRun = (root: string, sessionId: string) =>
  Effect.gen(function* () {
    yield* cliOn(root, [
      "session",
      "start",
      sessionId,
      "--expected-revision",
      held(root, sessionId).revision,
      "--no-wait",
    ]);
    yield* Effect.sync(() => held(root, sessionId).state).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("100 millis"),
        times: 100,
        until: (state) => state === "running",
      }),
    );
  });

/**
 * A resume sent straight to the Node as raw JSON, with no client supervision:
 * the SDK client takes no parent claim its supervised path did not make. Its
 * refusal code, or the state the Node answered.
 */
const rawResume = (
  node: { readonly origin: string; readonly root: string },
  sessionId: string,
  parent?: { readonly sessionId: string },
) =>
  Effect.map(
    raw(node, {
      method: "session.resume",
      parameters: {
        commandId: `command_raw_resume_${String(messages)}`,
        expectedRevision: held(node.root, sessionId).revision,
        sessionId,
        ...(parent === undefined
          ? {}
          : { parent: { ...parent, children: { live: 0, total: 0 } } }),
      },
    }),
    (answer) =>
      answer.ok
        ? (answer.result as { readonly session: Session }).session.state
        : answer.error.code,
  );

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

      expect(yield* rawResume(node, child)).toBe("storage_conflict");
      expect(yield* rawResume(node, child, { sessionId: child })).toBe(
        "storage_conflict",
      );
      expect(held(root, child).state).toBe("stopped");
      // The Node holds no orphan mark, so the parent's claim is all it asks.
      const resumed = yield* rawResume(node, child, { sessionId: parentId });
      expect(["failed", "stopped", "storage_conflict"]).not.toContain(resumed);
      expect(held(root, child).state).not.toBe("stopped");
    }).pipe(
      Effect.scoped,
      Effect.provide([interactionTestPlatform, NodeCrypto.layer]),
    ),
  120_000,
);

/** `session stop <parent> --children` by the built CLI: its exit code, and each Session it names as `<ID> <state or refusal> under <its parent>`. */
const stopSubtree = (root: string, parentId: string) =>
  Effect.map(
    runInteractionTestCli(root, [
      "session",
      "stop",
      parentId,
      "--expected-revision",
      held(root, parentId).revision,
      "--children",
    ]),
    ({ code, stdout }) => {
      const { children } = (
        JSON.parse(stdout) as {
          readonly result: {
            readonly result: {
              readonly children: readonly {
                readonly error?: { readonly code: string };
                readonly parentSessionId?: string;
                readonly sessionId?: string;
                readonly state?: string;
              }[];
            };
          };
        }
      ).result.result;
      return {
        code,
        named: children
          .map(
            ({ error, parentSessionId, sessionId, state }) =>
              `${String(sessionId)} ${String(state ?? error?.code)} under ${String(parentSessionId)}`,
          )
          .toSorted(),
      };
    },
  );

it.live.skipIf(process.platform !== "linux")(
  "the built CLI's `session stop --children` stops the whole subtree on the parent's own Node with one stop each, a never-started Session and grandchildren included, names a grandchild its Node refuses with that refusal and exit 75, and a start can no longer run a stopped one (D-375, D-389)",
  () =>
    Effect.gen(function* () {
      const node = yield* withParent("maia-children-");
      const { parentId, root, workspaceId } = node;
      const idle = yield* spawnOn(node, "spawn_idle");
      const running = yield* spawnOn(node, "spawn_run");
      yield* startAndRun(root, running);
      const below = { ...node, parentId: running };
      const grandIdle = yield* spawnOn(below, "spawn_grand_idle");
      const grandRunning = yield* spawnOn(below, "spawn_grand_run");
      yield* startAndRun(root, grandRunning);
      const subtree = [idle, running, grandIdle, grandRunning];
      expect(subtree.map((id) => held(root, id).state)).toEqual([
        "idle",
        "running",
        "idle",
        "running",
      ]);

      expect(yield* stopSubtree(root, parentId)).toEqual({
        code: 0,
        named: [
          `${idle} stopped under ${parentId}`,
          `${running} stopped under ${parentId}`,
          `${grandIdle} stopped under ${running}`,
          `${grandRunning} stopped under ${running}`,
        ].toSorted(),
      });
      expect(subtree.map((id) => held(root, id).state)).toEqual(
        subtree.map(() => "stopped"),
      );
      expect(subtree.map((id) => stopsOf(root, id))).toEqual([1, 1, 1, 1]);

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

      // A grandchild its Node refuses to stop. No operation holds a
      // never-started Session in a state a stop refuses, so the test writes
      // that state into this Node's own database.
      const second = { ...node, parentId: yield* createOn(root, workspaceId) };
      const child = yield* spawnOn(second, "spawn_second");
      const kept = yield* spawnOn(
        { ...node, parentId: child },
        "spawn_second_grand",
      );
      withDatabase(root, (database) =>
        database
          .prepare(
            "UPDATE sessions SET state = 'interrupted' WHERE session_id = ?",
          )
          .run(kept),
      );
      expect(yield* stopSubtree(root, second.parentId)).toEqual({
        code: 75,
        named: [
          `${child} stopped under ${second.parentId}`,
          `${kept} storage_conflict under ${child}`,
        ].toSorted(),
      });
      expect([child, kept].map((id) => stopsOf(root, id))).toEqual([1, 0]);
      expect(held(root, kept).state).toBe("interrupted");
    }).pipe(
      Effect.scoped,
      Effect.provide([interactionTestPlatform, NodeCrypto.layer]),
    ),
  120_000,
);

// A Session that answers every stop busy, on two started Nodes (P1-21): its
// refusal is its own answer, not its Node's silence. Each busy pass runs the
// real 12 s fleet ask deadline (24 s of the test).

/** Each line of a pass as `<Node> <ID> <outcome or refusal code> under <its parent>`, sorted; a Node that gave no answer as `<Node> no answer`. */
const namedBy = (
  pass: Effect.Success<ReturnType<typeof reconcileSubtree<never>>>,
) =>
  pass.ok
    ? pass.value
        .map((line) =>
          "outcome" in line
            ? `${line.node} ${line.sessionId} ${line.error?.code ?? line.outcome} under ${line.parentSessionId}`
            : `${line.node} no answer`,
        )
        .toSorted()
    : [pass.error.code];

/** Writes a Session's state into its Node's own database: no operation holds a never-started Session in a state a stop refuses. */
const writeState = (root: string, sessionId: string, state: string) =>
  withDatabase(root, (database) =>
    database
      .prepare("UPDATE sessions SET state = ? WHERE session_id = ?")
      .run(state, sessionId),
  );

it.live.skipIf(process.platform !== "linux")(
  "on two started Nodes a grandchild that answers every stop busy is refused with its Node's code and never orphaned, and its Node is still asked: the Sessions below its sibling stop; the built CLI's second stop names reconcile, which stops the busy one once it can, one stop receipt each (D-SPAWN)",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const roots = yield* Effect.all(
        ["maia-busy-a-", "maia-busy-b-"].map((prefix) =>
          fs.makeTempDirectoryScoped({ directory: "/tmp", prefix }),
        ),
      );
      const [rootA = "", rootB = ""] = roots;
      const a = yield* setUp(rootA);
      const b = yield* setUp(rootB);
      const rootId = yield* parentOn(a, "busy");
      const parentId = yield* childOn(
        a,
        { depth: 0, sessionId: rootId },
        "busy_child",
      );
      const under = { depth: 1, sessionId: parentId };
      const busy = yield* childOn(b, under, "busy_grand");
      const done = yield* childOn(b, under, "done_grand");
      yield* linked(a, { childId: busy, parentId });
      yield* linked(a, { childId: done, parentId });
      const below = { depth: 2, sessionId: done };
      const running = yield* childOn(b, below, "great_run");
      yield* startAndRun(rootB, running);
      const idle = yield* childOn(b, below, "great_idle");
      const calm = held(rootB, busy).state;
      writeState(rootB, busy, "interrupted");
      const onB = [busy, done, running, idle];
      const stops = () => onB.map((id) => stopsOf(rootB, id));
      const fleet = fleetOf(a.client, b.client);
      const root = { node: "local", sessionId: rootId };

      // The parent stops alone, as `maia session stop` without `--children` leaves it.
      yield* cliOn(rootA, [
        "session",
        "stop",
        rootId,
        "--expected-revision",
        held(rootA, rootId).revision,
      ]);
      expect(namedBy(yield* cancelSubtree(fleet, root))).toEqual(
        [
          `local ${parentId} stopped under ${rootId}`,
          `worker ${busy} storage_conflict under ${parentId}`,
          `worker ${done} stopped under ${parentId}`,
          `worker ${running} stopped under ${done}`,
          `worker ${idle} stopped under ${done}`,
        ].toSorted(),
      );
      expect(stops()).toEqual([0, 1, 1, 1]);
      expect(stopsOf(rootA, parentId)).toBe(1);
      // A refusal marks no orphan on the parent's Node.
      const shown = yield* a.client.showSession(
        { sessionId: parentId },
        options(),
      );
      expect((shown.remoteChildren ?? []).map(({ state }) => state)).toEqual([
        "linked",
        "linked",
      ]);

      // A second stop of the stopped parent walks nothing and names the command that does.
      const again = yield* runInteractionTestCli(rootA, [
        "session",
        "stop",
        rootId,
        "--expected-revision",
        held(rootA, rootId).revision,
        "--children",
      ]);
      expect(again.code).toBe(75);
      expect(again.stderr).toContain(`maia session reconcile ${rootId}`);
      expect(interactionCliError(again)).toBe("storage_conflict");

      // Reconciling the stopped parent asks B again: still busy, still named.
      expect(namedBy(yield* reconcileSubtree(fleet, root))).toEqual([
        `worker ${busy} storage_conflict under ${parentId}`,
      ]);
      expect(stops()).toEqual([0, 1, 1, 1]);
      writeState(rootB, busy, calm ?? "idle");
      expect(namedBy(yield* reconcileSubtree(fleet, root))).toEqual([
        `worker ${busy} stopped under ${parentId}`,
      ]);
      expect(namedBy(yield* reconcileSubtree(fleet, root))).toEqual([]);
      expect(stops()).toEqual([1, 1, 1, 1]);
      expect(onB.map((id) => held(rootB, id).state)).toEqual(
        onB.map(() => "stopped"),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide([interactionTestPlatform, NodeCrypto.layer]),
    ),
  120_000,
);
