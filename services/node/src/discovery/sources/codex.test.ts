import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import { CODEX_DRIVER_SOURCE, codexThread } from "../testing/fixtures.js";

import { makeCodexThreadStore } from "./codex.js";

const now = 1_790_000_000;
let root = "";

const store = () =>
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
                join(root, "threads.json"),
              ],
            }),
          temporaryDirectory: join(root, "tmp"),
        }),
      ),
      Effect.provide(NodeFileSystem.layer),
    ),
  );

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
    const listing = await Effect.runPromise(codex.list((now - 1000) * 1000));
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
    const listing = await Effect.runPromise(codex.list(0));
    expect(listing.threads).toHaveLength(63);
  });

  it("shows a user thread, hides workers and unknown ids, and reads items", async () => {
    const codex = await store();
    const shown = await Effect.runPromise(codex.show("thread_user"));
    expect(shown?.id).toBe("thread_user");
    expect(await Effect.runPromise(codex.show("thread_child"))).toBeUndefined();
    expect(await Effect.runPromise(codex.show("missing"))).toBeUndefined();
    const items = await Effect.runPromise(codex.items("thread_user"));
    expect(items).toHaveLength(2);
  });

  it("pages a paginated thread through thread/turns/list, oldest first", async () => {
    const codex = await store();
    const items = await Effect.runPromise(codex.items("thread_paged"));
    expect(items).toMatchObject([{ id: "p1" }, { id: "p2" }, { id: "p3" }]);
    const log = await readFile(join(root, "driver.log"), "utf8");
    const pages = log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { method: string; params: unknown })
      .filter((request) => request.method === "thread/turns/list");
    expect(pages).toHaveLength(3);
    expect(pages[0]?.params).toMatchObject({
      itemsView: "full",
      sortDirection: "asc",
      threadId: "thread_paged",
    });
  });
});
