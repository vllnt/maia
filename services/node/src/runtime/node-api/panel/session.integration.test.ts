import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import { it } from "@effect/vitest";
import {
  type LocalNodeClient,
  MaiaClientError,
  type NodeChange,
} from "@maiaos/sdk";
import { createBrowserTransport } from "@maiaos/sdk/browser";
import {
  type BrowserWebSocket,
  createBrowserNodeChangeSource,
  createLocalNodeEffectClient,
} from "@maiaos/sdk/browser/effect";
import { connectNodeApi } from "@maiaos/sdk/node";
import {
  Cause,
  Clock,
  Config,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  type Layer,
  Option,
  Queue,
  Ref,
  Schedule,
  type Scope,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { describe, expect } from "vitest";

import {
  createInteractionTestRepository,
  interactionTestPlatform,
} from "../../../testing/built-interaction.js";
import { builtNodeHeadroomEnvironment } from "../../../testing/built-node-environment.js";

// G01: the SDK's browser stream relay against the built Node's own panel. A
// person signs in with an operator pairing code; the relay then tickets each
// subscription, opens the panel's observation socket and resumes from its
// cursor, as a page the Node serves does.

const NODE_BIN = fileURLToPath(
  new URL("../../../../dist/bin/maia-node.mjs", import.meta.url),
);
const PROFILE = "browser-stream";

/** A fresh root with a panel build; a short one, since the Node's Unix socket path must stay under 100 bytes. */
const makeRoot = Effect.acquireRelease(
  Effect.promise(async () => {
    const made = await mkdtemp(join("/tmp", "maia-bstream-"));
    await mkdir(join(made, "panel"));
    await writeFile(
      join(made, "panel", "index.html"),
      "<!doctype html><title>panel</title>",
    );
    return made;
  }),
  (made) => Effect.promise(() => rm(made, { force: true, recursive: true })),
);

const environment = (at: string) => ({
  ...builtNodeHeadroomEnvironment,
  ["HOME"]: at,
  ["MAIA_HOME"]: join(at, "maia-home"),
  ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
  ["MAIA_NODE_TEST_PANEL_DIRECTORY"]: join(at, "panel"),
  ["MAIA_NODE_TEST_RUNTIME_ROOT"]: at,
  ["MAIA_TEST_MODE"]: "1",
  ["PATH"]: `${dirname(process.execPath)}:/usr/bin:/bin`,
  ["TMPDIR"]: at,
  ["XDG_STATE_HOME"]: join(at, "state"),
});

/** Starts the built Node with a panel build and waits for readiness. */
const startNode = (root: string) =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<true>();
    const handle = yield* ChildProcess.make(
      process.execPath,
      [NODE_BIN, "--desktop", "--profile", PROFILE, "--json"],
      {
        cwd: root,
        env: environment(root),
        extendEnv: false,
        forceKillAfter: "2 seconds",
        stderr: "pipe",
        stdin: "ignore",
        stdout: "pipe",
      },
    );
    yield* handle.stdout.pipe(
      Stream.decodeText,
      Stream.runForEach((text) =>
        text.includes('"lifecycle":"ready"')
          ? Deferred.succeed(ready, true)
          : Effect.void,
      ),
      Effect.forkScoped,
    );
    yield* handle.stderr.pipe(Stream.runDrain, Effect.forkScoped);
    yield* Deferred.await(ready).pipe(Effect.timeout("20 seconds"));
  });

const call = <TValue>(run: () => Promise<TValue>) =>
  Effect.tryPromise({ catch: (error) => error, try: run });

/** A person's operator pairing code, redeemed at the panel's sign-in: the cookie and the session value. */
const signIn = (client: LocalNodeClient, origin: string) =>
  Effect.gen(function* () {
    const change = { kind: "create", role: "operator" } as const;
    const { method: _, ...preview } = yield* call(() =>
      client.previewPairing(
        { change, commandId: "command_bstream_pair" },
        { messageId: "request_bstream_pair_preview" },
      ),
    );
    const confirmed = yield* call(() =>
      client.confirmPairing(preview, {
        messageId: "request_bstream_pair_confirm",
      }),
    );
    const reply = yield* call(() =>
      fetch(`${origin}/panel/session`, {
        body: JSON.stringify({ code: confirmed.code }),
        headers: { ["content-type"]: "application/json", origin },
        method: "POST",
      }),
    );
    expect(reply.status).toBe(200);
    const cookie = /^maia-panel=[^;]+/u.exec(
      reply.headers.get("set-cookie") ?? "",
    )?.[0];
    const { session } = (yield* call(() => reply.json())) as {
      readonly session: string;
    };
    return { cookie: cookie ?? "", session };
  });

/** A Node.js socket seen through the part of a browser socket the relay uses. */
const browserSocket = (socket: NodeWS.WebSocket): BrowserWebSocket => ({
  addEventListener: (type, listener) => {
    socket.addEventListener(type, (event) => {
      listener("data" in event ? { data: event.data } : {});
    });
  },
  close: (code, reason) => {
    socket.close(code, reason);
  },
  send: (data) => {
    socket.send(data);
  },
});

/** A socket the relay opened, with the time it opened. */
type TrackedSocket = {
  readonly opened: Ref.Ref<Option.Option<number>>;
  readonly socket: NodeWS.WebSocket;
};

type SignedIn = { readonly cookie: string; readonly session: string };

/** The page's `fetch`: Node.js adds the Origin and the cookie a browser sends itself. */
const pageFetch =
  (origin: string, signedIn: SignedIn): typeof globalThis.fetch =>
  (input, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set("cookie", signedIn.cookie);
    headers.set("origin", origin);
    return fetch(input, { ...init, headers });
  };

/** The browser's source as a page on `origin` builds it. */
const browserSource = (
  origin: string,
  signedIn: SignedIn,
  sockets: TrackedSocket[],
) => {
  let next = 0;
  return createBrowserNodeChangeSource({
    fetch: pageFetch(origin, signedIn),
    nextId: () => Effect.sync(() => `request_bstream_${String((next += 1))}`),
    origin,
    session: () => signedIn.session,
    webSocket: (url, protocols) => {
      const socket = new NodeWS.WebSocket(url, [...protocols], { origin });
      const opened = Ref.makeUnsafe(Option.none<number>());
      socket.addEventListener("open", () => {
        Effect.runSync(
          Effect.flatMap(nowMs, (at) => Ref.set(opened, Option.some(at))),
        );
      });
      sockets.push({ opened, socket });
      return browserSocket(socket);
    },
  });
};

/** Runs a stream into a queue the test takes from. */
const queueOf = <TValue>(stream: Stream.Stream<TValue, MaiaClientError>) =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<TValue, MaiaClientError>();
    yield* stream.pipe(
      Stream.runForEach((value) => Queue.offer(queue, value)),
      Effect.catch((error) => Queue.fail(queue, error)),
      Effect.forkScoped,
    );
    return queue;
  });

const takeWithin = <TValue>(queue: Queue.Queue<TValue, MaiaClientError>) =>
  Queue.take(queue).pipe(Effect.timeout("10 seconds"));

const registerProject = (node: Live, name: string) =>
  Effect.gen(function* () {
    const parent = join(node.root, name);
    yield* Effect.promise(() => mkdir(parent));
    const rootPath = yield* createInteractionTestRepository(parent);
    return yield* call(() =>
      node.client.registerProject(
        { commandId: `command_${name}`, expectedRevision: "0", name, rootPath },
        { messageId: `request_${name}` },
      ),
    );
  });

type Live = {
  readonly client: LocalNodeClient;
  readonly instanceId: string;
  readonly origin: string;
  readonly root: string;
  readonly signedIn: SignedIn;
};

const live = (
  name: string,
  test: (
    node: Live,
  ) => Effect.Effect<
    void,
    unknown,
    Layer.Success<typeof interactionTestPlatform> | Scope.Scope
  >,
) => {
  it.live(
    name,
    () =>
      Effect.gen(function* () {
        const root = yield* makeRoot;
        yield* startNode(root);
        const { client, descriptor, status } = yield* call(() =>
          connectNodeApi({ profile: PROFILE, runtimeRootOverride: root }),
        );
        const origin = descriptor.endpoint.origin;
        const signedIn = yield* signIn(client, origin);
        yield* test({
          client,
          instanceId: status.instanceId,
          origin,
          root,
          signedIn,
        });
      }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform)),
    90_000,
  );
};

describe("browser stream relay against the built Node's panel (G01)", () => {
  live(
    "delivers a commit, then after a dropped socket tickets again and resumes from its cursor with no record lost or repeated",
    (node) =>
      Effect.gen(function* () {
        const sockets: TrackedSocket[] = [];
        const changes = yield* queueOf(
          browserSource(node.origin, node.signedIn, sockets).watchNodeChanges(
            node.instanceId,
          ),
        );
        expect((yield* takeWithin(changes)).kind).toBe("resync");
        const first = yield* registerProject(node, "bstream_one");
        const before = yield* takeWithin(changes);
        expect(before.kind === "records" && before.changed).toContainEqual(
          expect.objectContaining({ id: first.project.id }),
        );
        sockets[0]?.socket.terminate();
        const second = yield* registerProject(node, "bstream_two");
        const after = yield* takeWithin(changes);
        const ids =
          after.kind === "records"
            ? (after.changed ?? []).map((changed) => changed.id)
            : [];
        expect(ids).toContain(second.project.id);
        expect(ids).not.toContain(first.project.id);
        expect(sockets).toHaveLength(2);
        expect(new Set(sockets.map(({ socket }) => socket.url)).size).toBe(2);
      }),
  );

  live(
    "attaches to a Session through session.attach on the panel socket, and an unknown Session fails typed",
    (node) =>
      Effect.gen(function* () {
        const registered = yield* registerProject(node, "bstream_session");
        const created = yield* call(() =>
          node.client.createSession(
            {
              commandId: "command_bstream_create",
              expectedRevision: "0",
              workspaceId: registered.workspace.id,
            },
            { messageId: "request_bstream_session" },
          ),
        );
        const source = browserSource(node.origin, node.signedIn, []);
        const items = yield* queueOf(source.watchSession(created.session.id));
        expect(yield* takeWithin(items)).toEqual({ kind: "resync" });
        expect(yield* takeWithin(items)).toEqual({
          kind: "synchronized",
          openItems: [],
          sequence: 0,
        });
        const missing = yield* source
          .watchSession("session_absent")
          .pipe(Stream.runDrain, Effect.exit);
        expect(Exit.isFailure(missing)).toBe(true);
        const error = Exit.isFailure(missing)
          ? Option.getOrUndefined(Cause.findErrorOption(missing.cause))
          : undefined;
        expect(error).toBeInstanceOf(MaiaClientError);
        expect(error).toMatchObject({
          code: "remote_error",
          remoteError: { code: "resource_not_found" },
        });
      }),
  );
});

// D-337 latency bench on loopback, measured on the client alone (operation
// sent -> its answer or the event it causes arrives), so no clock skew counts.
// CI runs 20 samples and 3 drops and checks that the stream loses and repeats
// no record. `MAIA_G01_BENCH_SAMPLES=200 MAIA_G01_BENCH_DROPS=10
// MAIA_G01_BENCH_REPORT=<file> pnpm --filter @maiaos/node exec vitest run
// src/runtime/node-api/panel/session.integration.test.ts -t latency` writes
// the figures the budget names to <file>.

const BENCH = Config.all({
  drops: Config.Int("MAIA_G01_BENCH_DROPS").pipe(Config.withDefault(3)),
  report: Config.option(Config.String("MAIA_G01_BENCH_REPORT")),
  samples: Config.Int("MAIA_G01_BENCH_SAMPLES").pipe(Config.withDefault(20)),
});

const nowMs = Effect.map(
  Clock.currentTimeNanos,
  (nanos) => Number(nanos) / 1_000_000,
);

const percentile = (samples: readonly number[], ratio: number) =>
  samples.toSorted((left, right) => left - right)[
    Math.max(0, Math.ceil(ratio * samples.length) - 1)
  ] ?? Number.NaN;

const figures = (samples: readonly number[]) => ({
  n: samples.length,
  p50: Number(percentile(samples, 0.5).toFixed(1)),
  p95: Number(percentile(samples, 0.95).toFixed(1)),
});

/** One delivered change, stamped when the stream emitted it. */
type Arrival = { readonly at: number; readonly ids: readonly string[] };

/** Retries `probe` every 2 ms until it holds a value, for at most 10 seconds. */
const eventually = <TValue>(probe: Effect.Effect<Option.Option<TValue>>) =>
  probe.pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail("not yet" as const),
        onSome: Effect.succeed,
      }),
    ),
    Effect.retry(Schedule.spaced("2 millis")),
    Effect.timeout("10 seconds"),
  );

/** The Node's changes into a list of arrivals, and each `id@revision` into a count. */
const recordArrivals = (stream: Stream.Stream<NodeChange, MaiaClientError>) =>
  Effect.gen(function* () {
    const arrivals = yield* Ref.make<readonly Arrival[]>([]);
    const counts = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
    yield* stream.pipe(
      Stream.runForEach((change) =>
        Effect.gen(function* () {
          const at = yield* nowMs;
          const changed =
            change.kind === "records" ? (change.changed ?? []) : [];
          yield* Ref.update(arrivals, (list) => [
            ...list,
            { at, ids: changed.map(({ id }) => id) },
          ]);
          yield* Ref.update(
            counts,
            (map) =>
              new Map([
                ...map,
                ...changed.map(({ id, revision }) => {
                  const key = `${id}@${revision}`;
                  return [key, (map.get(key) ?? 0) + 1] as const;
                }),
              ]),
          );
        }),
      ),
      Effect.forkScoped,
    );
    const arrivalOf = (id: string) =>
      eventually(
        Effect.map(Ref.get(arrivals), (list) =>
          Option.fromNullishOr(list.find(({ ids }) => ids.includes(id))?.at),
        ),
      );
    return { arrivalOf, arrivals, counts };
  });

type Page = ReturnType<typeof createLocalNodeEffectClient>;

/** Times `count` runs of `sample`, one after another. */
const timed = (
  count: number,
  sample: (index: number) => Effect.Effect<number, unknown>,
) =>
  Effect.forEach(
    Array.from({ length: count }, (_, index) => index),
    sample,
  );

const agentChange = (projectId: string, index: number) =>
  ({
    change: {
      kind: "create",
      projectId,
      spec: {
        accountableActorId: "actor_local_user",
        harness: "claude-code",
        instruction: "Bench.",
        name: `Bench ${String(index)}`,
        placement: "local",
      },
    },
    commandId: `command_bench_agent_${String(index)}`,
  }) as const;

/** Drops the newest socket while the writer creates tasks; the time from its successor's open, and from the drop, to that socket's first record. */
const dropOnce = (
  sockets: readonly { readonly opened: Ref.Ref<Option.Option<number>> }[],
  drop: (index: number) => void,
  arrivals: Ref.Ref<readonly Arrival[]>,
) =>
  Effect.gen(function* () {
    yield* Effect.sleep("1 second");
    const before = sockets.length;
    const droppedAt = yield* nowMs;
    yield* Effect.sync(() => {
      drop(before - 1);
    });
    const openedAt = yield* eventually(
      Effect.suspend(() => {
        const successor = sockets[before];
        return successor === undefined
          ? Effect.succeed(Option.none<number>())
          : Ref.get(successor.opened);
      }),
    );
    const first = yield* eventually(
      Effect.map(Ref.get(arrivals), (list) =>
        Option.fromNullishOr(
          list.find(({ at, ids }) => at > openedAt && ids.length > 0)?.at,
        ),
      ),
    );
    return { fromDrop: first - droppedAt, fromOpen: first - openedAt };
  });

const loadAverage = Effect.flatMap(FileSystem.FileSystem, (fs) =>
  fs
    .readFileString("/proc/loadavg")
    .pipe(Effect.map((text) => text.split(" ").slice(0, 3).join(" "))),
);

/** Creates a task every 25 ms and keeps each created task's ID. */
const steadyWriter = (
  create: (
    label: string,
  ) => Effect.Effect<{ readonly task: { readonly id: string } }, unknown>,
  written: Ref.Ref<readonly string[]>,
) =>
  Effect.gen(function* () {
    const count = yield* Ref.make(0);
    yield* Ref.updateAndGet(count, (value) => value + 1).pipe(
      Effect.flatMap((index) => create(`bench_steady_${String(index)}`)),
      Effect.flatMap(({ task }) =>
        Ref.update(written, (ids) => [...ids, task.id]),
      ),
      Effect.andThen(Effect.sleep("25 millis")),
      Effect.forever,
    );
  });

const confirmedMutation =
  (
    page: Page,
    projectId: string,
    arrivalOf: (id: string) => Effect.Effect<number, unknown>,
  ) =>
  (index: number) =>
    Effect.gen(function* () {
      const change = agentChange(projectId, index);
      const preview = yield* page.previewAgentChange(change, {
        messageId: `request_bench_agent_preview_${String(index)}`,
      });
      const sent = yield* nowMs;
      const confirmed = yield* page.confirmAgentChange(
        { ...change, inputDigest: preview.inputDigest, proof: preview.proof },
        { messageId: `request_bench_agent_confirm_${String(index)}` },
      );
      const answered = yield* nowMs;
      const arrived = yield* arrivalOf(confirmed.agent.id);
      return { answer: answered - sent, event: arrived - sent };
    });

describe("browser stream relay latency on loopback (D-337)", () => {
  live(
    "measures event delivery, reads, confirmed mutations and reconnects, with no record lost or repeated",
    (node) =>
      Effect.gen(function* () {
        const { drops, report, samples } = yield* BENCH;
        const loadBefore = yield* loadAverage;
        const registered = yield* registerProject(node, "bstream_bench");
        const sockets: TrackedSocket[] = [];
        const page = createLocalNodeEffectClient(
          createBrowserTransport({
            fetch: pageFetch(node.origin, node.signedIn),
            origin: node.origin,
            session: () => node.signedIn.session,
          }),
        );
        const { arrivalOf, arrivals, counts } = yield* recordArrivals(
          browserSource(node.origin, node.signedIn, sockets).watchNodeChanges(
            node.instanceId,
          ),
        );
        yield* eventually(
          Effect.map(Ref.get(arrivals), (list) =>
            Option.fromNullishOr(list[0]),
          ),
        );
        const createTask = (label: string) =>
          page.createBoardTask(
            {
              commandId: `command_${label}`,
              path: "bench",
              text: `Bench ${label}`,
              workspaceId: registered.workspace.id,
            },
            { messageId: `request_${label}` },
          );
        const delivery = yield* timed(samples, (index) =>
          Effect.gen(function* () {
            const sent = yield* nowMs;
            const created = yield* createTask(
              `bench_delivery_${String(index)}`,
            );
            return (yield* arrivalOf(created.task.id)) - sent;
          }),
        );
        const reads = yield* timed(samples, (index) =>
          Effect.gen(function* () {
            const sent = yield* nowMs;
            yield* page.listProjects(
              { afterCursor: "0", limit: 20 },
              { messageId: `request_bench_read_${String(index)}` },
            );
            return (yield* nowMs) - sent;
          }),
        );
        const confirms = yield* Effect.forEach(
          Array.from({ length: samples }, (_, index) => index),
          confirmedMutation(page, registered.project.id, arrivalOf),
        );
        const written = yield* Ref.make<readonly string[]>([]);
        const writer = yield* Effect.forkScoped(
          steadyWriter(createTask, written),
        );
        const reconnects = yield* Effect.forEach(
          Array.from({ length: drops }),
          () =>
            dropOnce(
              sockets,
              (index) => {
                sockets[index]?.socket.terminate();
              },
              arrivals,
            ),
        );
        yield* Fiber.interrupt(writer);
        yield* Effect.sleep("1500 millis");
        const seen = yield* Ref.get(counts);
        const ids = yield* Ref.get(written);
        const lost = ids.filter(
          (id) => ![...seen.keys()].some((key) => key.startsWith(`${id}@`)),
        ).length;
        const repeated = [...seen.values()].filter((count) => count > 1).length;
        const figuresJson = JSON.stringify({
          confirmedMutationAnswerMs: figures(
            confirms.map(({ answer }) => answer),
          ),
          confirmedMutationEventMs: figures(confirms.map(({ event }) => event)),
          eventDeliveryMs: figures(delivery),
          loadAverage: { after: yield* loadAverage, before: loadBefore },
          readRoundTripMs: figures(reads),
          reconnect: {
            drops,
            firstRecordAfterDropMs: figures(
              reconnects.map(({ fromDrop }) => fromDrop),
            ),
            firstRecordAfterSocketOpenMs: figures(
              reconnects.map(({ fromOpen }) => fromOpen),
            ),
            lost,
            recordsWritten: ids.length,
            repeated,
          },
        });
        yield* Option.match(report, {
          onNone: () => Effect.void,
          onSome: (path) =>
            Effect.flatMap(FileSystem.FileSystem, (fs) =>
              fs.writeFileString(path, `${figuresJson}\n`),
            ),
        });
        expect({ lost, repeated, sockets: sockets.length }).toEqual({
          lost: 0,
          repeated: 0,
          sockets: drops + 1,
        });
      }),
  );
});
