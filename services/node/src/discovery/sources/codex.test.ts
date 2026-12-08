import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, Fiber, FileSystem, Queue } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import { makeSilentHarness } from "../../testing/silent-harness.js";
import { CODEX_DRIVER_SOURCE, codexThread } from "../testing/fixtures.js";

import { type CodexThreadStore, makeCodexThreadStore } from "./codex.js";
import type { ListingWindow, Position } from "./window.js";

const now = 1_790_000_000;
/** The user's own Codex account folder. */
const own = { kind: "system-default" } as const;
let root = "";

const windowOf = (since: number, after?: Position): ListingWindow => ({
  ...(after === undefined ? {} : { after }),
  keyOf: (nativeId) => `codex-cli\u0000${nativeId}`,
  since,
});
const positionOf = (updatedAt: number, id: string): Position => ({
  key: `codex-cli\u0000${id}`,
  time: updatedAt * 1000,
});

const recentThreads = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    codexThread({
      cwd: "/work/app",
      id: `recent_${String(index)}`,
      updatedAt: now - index,
    }),
  );

const store = (data = "threads.json") =>
  Effect.runPromise(
    FileSystem.FileSystem.pipe(
      Effect.map((fileSystem) =>
        makeCodexThreadStore({
          environment: Object.fromEntries([
            ["HOME", root],
            ["PATH", process.env.PATH],
          ]),
          fileSystem,
          maiaVersion: "0.0.0",
          manager: makeTestProcessResourceManager().manager,
          resolveExecutable: () =>
            Effect.succeed({
              executable: process.execPath,
              prefixArguments: [
                join(root, "driver.mjs"),
                join(root, "driver.log"),
                join(root, data),
              ],
            }),
          temporaryDirectory: join(root, "tmp"),
        }),
      ),
      Effect.provide(NodeFileSystem.layer),
    ),
  );

const listRecent = async (count: number, after?: Position) => {
  await writeFile(
    join(root, "many.json"),
    JSON.stringify({ items: {}, threads: recentThreads(count) }),
  );
  const codex = await store("many.json");
  return Effect.runPromise(codex.list(windowOf((now - 10_000) * 1000, after)));
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "maia-codex-"));
  await writeFile(join(root, "driver.mjs"), CODEX_DRIVER_SOURCE);
  const threads = [
    codexThread({ cwd: "/work/app", id: "thread_user", updatedAt: now }),
    codexThread({
      cwd: "/work/app",
      historyMode: "paginated",
      id: "thread_paged",
      updatedAt: now - 5,
    }),
    codexThread({
      cwd: "/work/app",
      id: "thread_voice",
      threadSource: "voice_chat",
      updatedAt: now - 10,
    }),
    codexThread({
      cwd: "/work/app",
      id: "thread_child",
      parentThreadId: "thread_user",
      updatedAt: now - 20,
    }),
    codexThread({
      cwd: "/work/app",
      id: "thread_review",
      threadSource: "guardian_review",
      updatedAt: now - 30,
    }),
    codexThread({
      cwd: "/work/app",
      id: "thread_maia",
      originator: "maia_node",
      updatedAt: now - 40,
    }),
    ...Array.from({ length: 60 }, (_, index) =>
      codexThread({
        cwd: "/work/old",
        id: `thread_old_${String(index)}`,
        updatedAt: now - 100_000 - index,
      }),
    ),
  ];
  const items = Object.fromEntries([
    [
      "thread_user",
      [
        {
          content: [{ text: "Fix it", type: "text" }],
          id: "i1",
          type: "userMessage",
        },
        { id: "i2", text: "Done.", type: "agentMessage" },
      ],
    ],
    [
      "thread_paged",
      ["p1", "p2", "p3"].map((id) => ({ id, text: id, type: "agentMessage" })),
    ],
  ]);
  await writeFile(
    join(root, "threads.json"),
    JSON.stringify({ items, threads }),
  );
});

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

describe("Codex threads through app-server", () => {
  it("keeps user threads in the window and counts workers and Maia's own", async () => {
    const codex = await store();
    const listing = await Effect.runPromise(
      codex.list(windowOf((now - 1000) * 1000)),
    );
    expect(listing.threads.map((thread) => thread.id)).toEqual([
      "thread_user",
      "thread_paged",
      "thread_voice",
    ]);
    expect(listing).toMatchObject({ maiaOwned: 1, subagent: 2 });
    expect(listing.threads[0]).toMatchObject({
      branch: "main",
      cwd: "/work/app",
      updatedAt: now * 1000,
    });
    const log = await readFile(join(root, "driver.log"), "utf8");
    const list = log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { method: string; params: unknown })
      .find((request) => request.method === "thread/list");
    expect(list?.params).toMatchObject({
      modelProviders: [],
      sortKey: "updated_at",
      useStateDbOnly: true,
    });
  });

  it("pages until threads fall outside the window", async () => {
    const codex = await store();
    const listing = await Effect.runPromise(codex.list(windowOf(0)));
    expect(listing.threads).toHaveLength(63);
    expect(listing.resumeAfter).toBeUndefined();
  });

  it("lists scripted exec threads beside interactive ones", async () => {
    await writeFile(
      join(root, "exec.json"),
      JSON.stringify({
        items: {},
        threads: [
          codexThread({ cwd: "/work/app", id: "by_hand", updatedAt: now }),
          codexThread({
            cwd: "/work/app",
            id: "by_script",
            source: "exec",
            updatedAt: now - 5,
          }),
        ],
      }),
    );
    const codex = await store("exec.json");
    const listing = await Effect.runPromise(
      codex.list(windowOf((now - 1000) * 1000)),
    );
    expect(listing.threads.map((thread) => thread.id)).toEqual([
      "by_hand",
      "by_script",
    ]);
    expect(listing.resumeAfter).toBeUndefined();
  });

  it("stops at its bound and says where to resume", async () => {
    const within = await listRecent(3000);
    expect(within.threads).toHaveLength(3000);
    expect(within.resumeAfter).toBeUndefined();
    const beyond = await listRecent(3001);
    expect(beyond.threads).toHaveLength(3000);
    expect(beyond.resumeAfter).toEqual(positionOf(now - 2999, "recent_2999"));
  });

  it("resumes after a position: earlier threads are read, dropped and not counted against the bound", async () => {
    const tail = await listRecent(3001, positionOf(now - 2999, "recent_2999"));
    expect(tail.threads.map((thread) => thread.id)).toEqual(["recent_3000"]);
    expect(tail.resumeAfter).toBeUndefined();
    const middle = await listRecent(
      6100,
      positionOf(now - 2999, "recent_2999"),
    );
    expect(middle.threads).toHaveLength(3000);
    expect(middle.threads[0]?.id).toBe("recent_3000");
    expect(middle.resumeAfter).toEqual(positionOf(now - 5999, "recent_5999"));
  });

  it("splits 3,001 threads that share one time across two reads and loses none", async () => {
    await writeFile(
      join(root, "tie.json"),
      JSON.stringify({
        items: {},
        threads: Array.from({ length: 3001 }, (_, index) =>
          codexThread({
            cwd: "/work/app",
            id: `tie_${String(index).padStart(4, "0")}`,
            updatedAt: now,
          }),
        ),
      }),
    );
    const codex = await store("tie.json");
    const since = (now - 10) * 1000;
    const first = await Effect.runPromise(codex.list(windowOf(since)));
    expect(first.threads).toHaveLength(3000);
    const rest = await Effect.runPromise(
      codex.list(windowOf(since, first.resumeAfter)),
    );
    expect(rest.resumeAfter).toBeUndefined();
    const all = [...first.threads, ...rest.threads].map((thread) => thread.id);
    expect(rest.threads).toHaveLength(1);
    expect(new Set(all).size).toBe(3001);
  });

  it("bounds the pages a resume skips and ends truncated past them", async () => {
    await writeFile(
      join(root, "deep.json"),
      JSON.stringify({ items: {}, threads: recentThreads(10_300) }),
    );
    const codex = await store("deep.json");
    const listing = await Effect.runPromise(
      codex.list(
        windowOf(
          (now - 20_000) * 1000,
          positionOf(now - 10_250, "recent_10250"),
        ),
      ),
    );
    expect(listing.threads).toEqual([]);
    expect(listing.resumeAfter).toEqual({ key: "", time: 0 });
  });

  it("resumes from the raw rows when every thread read is Maia's or a worker", async () => {
    await writeFile(
      join(root, "owned.json"),
      JSON.stringify({
        items: {},
        threads: Array.from({ length: 3100 }, (_, index) =>
          codexThread({
            cwd: "/work/app",
            id: `owned_${String(index)}`,
            originator: "maia_node",
            updatedAt: now - index,
          }),
        ),
      }),
    );
    const codex = await store("owned.json");
    const listing = await Effect.runPromise(
      codex.list(windowOf((now - 10_000) * 1000)),
    );
    expect(listing.threads).toEqual([]);
    expect(listing.maiaOwned).toBe(3000);
    expect(listing.resumeAfter).toEqual(positionOf(now - 2999, "owned_2999"));
  });

  it("shows a user thread, hides workers and unknown ids, and reads items", async () => {
    const codex = await store();
    const shown = await Effect.runPromise(codex.show("thread_user"));
    expect(shown?.id).toBe("thread_user");
    expect(await Effect.runPromise(codex.show("thread_child"))).toBeUndefined();
    expect(await Effect.runPromise(codex.show("missing"))).toBeUndefined();
    const items = await Effect.runPromise(codex.items("thread_user", own));
    expect(items).toMatchObject([
      { item: { id: "i1" }, turnId: "turn_1" },
      { item: { id: "i2" }, turnId: "turn_1" },
    ]);
  });

  it("reads a thread's items from the account folder it is given, never the user's own", async () => {
    const account = join(root, "accounts", "codex-work");
    await mkdir(account, { recursive: true });
    await writeFile(
      join(account, "threads.json"),
      JSON.stringify({
        items: {
          ["thread_user"]: [
            { id: "w1", text: "Work account.", type: "agentMessage" },
          ],
        },
        threads: [
          codexThread({ cwd: "/work/app", id: "thread_user", updatedAt: now }),
        ],
      }),
    );
    const codex = await store();
    const managed = await Effect.runPromise(
      codex.items("thread_user", { kind: "maia-managed", path: account }),
    );
    const user = await Effect.runPromise(codex.items("thread_user", own));
    expect(managed.map(({ item }) => item)).toEqual([
      { id: "w1", text: "Work account.", type: "agentMessage" },
    ]);
    expect(user.map(({ item }) => item)).toMatchObject([
      { id: "i1" },
      { id: "i2" },
    ]);
  });

  it("reads the final turn even when history spans more than fifty pages", async () => {
    const id = "thread_long";
    await writeFile(
      join(root, "long.json"),
      JSON.stringify({
        items: {
          [id]: Array.from({ length: 51 }, (_, index) => ({
            id: `item_${String(index)}`,
            text: "reply",
            type: "agentMessage",
          })),
        },
        threads: [
          codexThread({
            cwd: "/work/app",
            historyMode: "paginated",
            id,
            updatedAt: now,
          }),
        ],
      }),
    );
    const codex = await store("long.json");
    const items = await Effect.runPromise(codex.items(id, own));
    expect(items).toHaveLength(51);
    expect(items.at(-1)?.item).toMatchObject({ id: "item_50" });
  });

  it("pages a paginated thread through thread/turns/list, oldest first", async () => {
    const codex = await store();
    const items = await Effect.runPromise(codex.items("thread_paged", own));
    expect(items).toEqual([
      { item: expect.objectContaining({ id: "p1" }), turnId: "turn_0" },
      { item: expect.objectContaining({ id: "p2" }), turnId: "turn_1" },
      { item: expect.objectContaining({ id: "p3" }), turnId: "turn_2" },
    ]);
    const log = await readFile(join(root, "driver.log"), "utf8");
    const pages = log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { method: string; params: unknown })
      .filter(
        (request) =>
          request.method === "thread/turns/list" &&
          (request.params as { threadId?: string }).threadId === "thread_paged",
      );
    expect(pages).toHaveLength(3);
    expect(pages[0]?.params).toMatchObject({
      itemsView: "full",
      sortDirection: "asc",
      threadId: "thread_paged",
    });
  });
});

/** A store on a harness that answers `initialize` and no other request. */
const silentStore = Effect.gen(function* () {
  const harness = yield* makeSilentHarness;
  const codex = makeCodexThreadStore({
    environment: {},
    fileSystem: FileSystem.makeNoop({ makeDirectory: () => Effect.void }),
    maiaVersion: "0.0.0",
    manager: harness.manager,
    resolveExecutable: () =>
      Effect.succeed({ executable: "codex", prefixArguments: [] }),
    temporaryDirectory: "/discovery",
  });
  return { codex, harness };
});

type Read = (codex: CodexThreadStore) => Effect.Effect<unknown, unknown>;

/**
 * The read waits on the request the harness leaves unanswered. It still
 * waits one millisecond before the deadline; at the deadline it fails, with
 * its process released and nothing left reading that process's output.
 */
const expectDeadline = (read: Read, unanswered: string) =>
  Effect.gen(function* () {
    const { codex, harness } = yield* silentStore;
    const reading = yield* Effect.forkChild(Effect.flip(read(codex)));
    expect(yield* Queue.take(harness.unanswered)).toBe(unanswered);
    yield* TestClock.adjust("9999 millis");
    expect(reading.pollUnsafe()).toBeUndefined();
    expect(yield* harness.active).toBe(1);
    expect(yield* harness.readers).toBe(2);
    yield* TestClock.adjust("1 millis");
    expect(yield* Fiber.join(reading)).toMatchObject({
      _tag: "NodeRuntimeError",
      code: "deadline_exceeded",
      retryable: true,
    });
    expect(yield* harness.active).toBe(0);
    expect(yield* harness.readers).toBe(0);
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);

describe("a harness that never answers a discovery read", () => {
  it.each<{ method: string; name: string; read: Read }>([
    {
      method: "thread/list",
      name: "list",
      read: (codex) => codex.list(windowOf(0)),
    },
    {
      method: "thread/read",
      name: "show",
      read: (codex) => codex.show("thread_user"),
    },
    {
      method: "thread/read",
      name: "items",
      read: (codex) => codex.items("thread_user", own),
    },
  ])(
    "ends $name at its deadline with a retryable refusal, the process released and no reader left",
    ({ method, read }) => expectDeadline(read, method),
  );
});
