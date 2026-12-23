import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import {
  MAX_SESSION_HTML_FILE_BYTES,
  MAX_SESSION_ITEM_HTML_BYTES,
  type SessionItem,
  type SessionStreamRecord,
  sessionStreamRecordSchema,
} from "@maiaos/protocol";
import { Duration, Effect, Exit, Fiber, Queue } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { readFileInside } from "../../worktree/index.js";
import type { SessionStreamIngest } from "../index.js";
import { SessionStreamState } from "../state/index.js";

import { followHtmlPages, HTML_PAGE_WAIT } from "./html.js";

/** A working directory with a folder beside it that a Session must not read. */
const folders = Effect.acquireRelease(
  Effect.promise(async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "maia-html-")));
    await mkdir(join(root, "work", "reports"), { recursive: true });
    await mkdir(join(root, "outside"));
    return { outside: join(root, "outside"), root, work: join(root, "work") };
  }),
  ({ root }) =>
    Effect.promise(() => rm(root, { force: true, recursive: true })),
);

const write = (path: string, content: string | Uint8Array) =>
  Effect.promise(() => writeFile(path, content));

const link = (target: string, path: string) =>
  Effect.promise(() => symlink(target, path));

const digestOf = (content: string | Uint8Array): string =>
  `sha256:${createHash("sha256").update(content).digest("hex")}`;

/** The real stream state behind an ingest, and each completed item as it lands. */
const streamed = Effect.gen(function* () {
  const state = new SessionStreamState({
    epoch: "instance_html",
    lastSequence: 0,
    now: () => "2026-10-02T10:00:00.000Z",
    sessionId: "session_html",
  });
  const landed = yield* Queue.unbounded<SessionItem>();
  const ingest: SessionStreamIngest = {
    items: {
      ...state.sink,
      itemCompleted: (input) => {
        state.itemCompleted(input);
        Queue.offerUnsafe(landed, input.item);
      },
    },
    turnCompleted: (status, failure) => {
      state.turnCompleted(status, failure);
    },
    turnStarted: (turnId) => {
      state.turnStarted(turnId);
    },
    turnSuspended: () => {
      state.suspend();
    },
  };
  return { ingest, landed, state };
});

type Change = Extract<
  SessionItem,
  { readonly kind: "file_change" }
>["changes"][number];

const changed = (
  ingest: SessionStreamIngest,
  changes: readonly Change[],
  status: "completed" | "failed" = "completed",
): void => {
  ingest.items.itemCompleted({
    item: { changes: [...changes], kind: "file_change" },
    key: `change_${changes.map((change) => change.path).join("_")}`,
    status,
  });
};

const settle = (ingest: SessionStreamIngest) => ingest.settled ?? Effect.void;

const completedItems = (records: readonly SessionStreamRecord[]) =>
  records.flatMap((record) =>
    record.type === "item.completed" ? [record.item] : [],
  );

/** A followed Session in an open turn. */
const session = Effect.gen(function* () {
  const paths = yield* folders;
  const stream = yield* streamed;
  const ingest = yield* followHtmlPages(stream.ingest, {
    readFile: readFileInside,
    worktree: paths.work,
  });
  ingest.turnStarted("turn_01");
  return { ...paths, ...stream, ingest };
});

describe("HTML pages in a Session stream", () => {
  it.effect(
    "reports a written page after its file change, with its path, size, digest and text, without waiting for the turn to end",
    () =>
      Effect.gen(function* () {
        const { ingest, landed, state, work } = yield* session;
        const page = "<h1>Report</h1>";
        yield* write(join(work, "reports", "index.html"), page);
        changed(ingest, [
          { change: "add", path: join(work, "reports", "index.html") },
        ]);
        expect(yield* Queue.take(landed)).toMatchObject({
          kind: "file_change",
        });
        const html = {
          file: {
            byteLength: 15,
            digest: digestOf(page),
            path: "reports/index.html",
          },
          html: page,
          kind: "html",
        };
        expect(yield* Queue.take(landed)).toEqual(html);
        const records = state.drain();
        expect(completedItems(records).at(-1)).toEqual(html);
        expect(
          records.map((record) => sessionStreamRecordSchema.parse(record)),
        ).toEqual(records);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reports a rewrite as a new part with a new digest, and a rewrite with the same bytes not at all",
    () =>
      Effect.gen(function* () {
        const { ingest, state, work } = yield* session;
        const change = { change: "update", path: "page.htm" } as const;
        yield* write(join(work, "page.htm"), "<p>one</p>");
        changed(ingest, [change]);
        yield* settle(ingest);
        changed(ingest, [change]);
        yield* settle(ingest);
        yield* write(join(work, "page.htm"), "<p>two</p>");
        changed(ingest, [change]);
        yield* settle(ingest);
        expect(
          completedItems(state.drain()).flatMap((item) =>
            item.kind === "html" ? [[item.file?.digest, item.html]] : [],
          ),
        ).toEqual([
          [digestOf("<p>one</p>"), "<p>one</p>"],
          [digestOf("<p>two</p>"), "<p>two</p>"],
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reports a page of a working directory named through a link when the change names it the same way, and not under the folder's other name",
    () =>
      Effect.gen(function* () {
        const { root, work } = yield* folders;
        const { ingest: plain, state } = yield* streamed;
        yield* link(work, join(root, "alias"));
        const ingest = yield* followHtmlPages(plain, {
          readFile: readFileInside,
          worktree: join(root, "alias"),
        });
        ingest.turnStarted("turn_01");
        yield* write(join(work, "resolved.html"), "<p>a</p>");
        yield* write(join(work, "named.html"), "<p>b</p>");
        changed(ingest, [
          { change: "add", path: join(work, "resolved.html") },
          { change: "add", path: join(root, "alias", "named.html") },
        ]);
        yield* settle(ingest);
        expect(
          completedItems(state.drain()).flatMap((item) =>
            item.kind === "html" ? [item.file?.path] : [],
          ),
        ).toEqual(["named.html"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "puts every page noted so far in the stream before the turn completes",
    () =>
      Effect.gen(function* () {
        const { ingest, state, work } = yield* session;
        yield* write(join(work, "last.html"), "<p>last</p>");
        changed(ingest, [{ change: "add", path: "last.html" }]);
        yield* settle(ingest);
        ingest.turnCompleted("completed");
        expect(
          state
            .drain()
            .map((record) =>
              record.type === "item.completed" ? record.item.kind : record.type,
            ),
        ).toEqual(["turn.started", "file_change", "html", "turn.completed"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reports a page over the text bound, or one that is not UTF-8, as its file reference alone",
    () =>
      Effect.gen(function* () {
        const { ingest, state, work } = yield* session;
        const large = "x".repeat(MAX_SESSION_ITEM_HTML_BYTES + 1);
        const latin = Uint8Array.from([60, 112, 62, 233]);
        const whole = "é".repeat(MAX_SESSION_ITEM_HTML_BYTES / 2);
        yield* write(join(work, "large.html"), large);
        yield* write(join(work, "latin.html"), latin);
        yield* write(join(work, "whole.html"), whole);
        changed(ingest, [
          { change: "add", path: "large.html" },
          { change: "add", path: "latin.html" },
          { change: "add", path: "whole.html" },
        ]);
        yield* settle(ingest);
        expect(completedItems(state.drain()).slice(1)).toEqual([
          {
            file: {
              byteLength: MAX_SESSION_ITEM_HTML_BYTES + 1,
              digest: digestOf(large),
              path: "large.html",
            },
            kind: "html",
          },
          {
            file: {
              byteLength: 4,
              digest: digestOf(latin),
              path: "latin.html",
            },
            kind: "html",
          },
          {
            file: {
              byteLength: MAX_SESSION_ITEM_HTML_BYTES,
              digest: digestOf(whole),
              path: "whole.html",
            },
            html: whole,
            kind: "html",
          },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reports nothing for a page outside the working directory, behind a link, over the file bound, deleted, missing, or from a change that failed",
    () =>
      Effect.gen(function* () {
        const { ingest, outside, state, work } = yield* session;
        yield* write(join(outside, "secret.html"), "<p>secret</p>");
        yield* link(join(outside, "secret.html"), join(work, "linked.html"));
        yield* link(outside, join(work, "folder"));
        yield* Effect.promise(() => mkdir(join(work, "named.html")));
        yield* write(join(work, "deleted.html"), "<p>gone</p>");
        yield* write(join(work, "failed.html"), "<p>failed</p>");
        yield* write(join(work, "notes.txt"), "<p>text</p>");
        yield* write(
          join(work, "huge.html"),
          new Uint8Array(MAX_SESSION_HTML_FILE_BYTES + 1),
        );
        changed(ingest, [
          { change: "add", path: join(outside, "secret.html") },
          { change: "add", path: "../outside/secret.html" },
          { change: "add", path: "linked.html" },
          { change: "add", path: "folder/secret.html" },
          { change: "add", path: "named.html" },
          { change: "delete", path: "deleted.html" },
          { change: "add", path: "missing.html" },
          { change: "add", path: "notes.txt" },
          { change: "add", path: "huge.html" },
        ]);
        changed(ingest, [{ change: "add", path: "failed.html" }], "failed");
        yield* settle(ingest);
        expect(completedItems(state.drain()).map((item) => item.kind)).toEqual([
          "file_change",
          "file_change",
        ]);
      }).pipe(Effect.scoped),
  );
});

/** A followed Session in an open turn whose read of `stuck.html` is `stuck`. */
const sessionWith = (stuck: Effect.Effect<never>) =>
  Effect.gen(function* () {
    const paths = yield* folders;
    const stream = yield* streamed;
    const ingest = yield* followHtmlPages(stream.ingest, {
      readFile: (root, path, maximumBytes) =>
        path === "stuck.html"
          ? stuck
          : readFileInside(root, path, maximumBytes),
      worktree: paths.work,
    });
    ingest.turnStarted("turn_01");
    return { ...paths, ...stream, ingest };
  });

const htmlPaths = (records: readonly SessionStreamRecord[]) =>
  completedItems(records).flatMap((item) =>
    item.kind === "html" ? [item.file?.path] : [],
  );

describe("the wait for the HTML pages of a turn", () => {
  it.effect(
    "ends after its bound when a read never answers and cannot be interrupted, and the next page is still reported",
    () =>
      Effect.gen(function* () {
        const { ingest, state, work } = yield* sessionWith(
          Effect.uninterruptible(Effect.never),
        );
        changed(ingest, [{ change: "add", path: "stuck.html" }]);
        const waiting = yield* Effect.forkChild(settle(ingest));
        yield* TestClock.adjust(
          Duration.subtract(HTML_PAGE_WAIT, Duration.millis(1)),
        );
        expect(waiting.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 millis");
        yield* Fiber.join(waiting);
        yield* write(join(work, "next.html"), "<p>next</p>");
        changed(ingest, [{ change: "add", path: "next.html" }]);
        yield* settle(ingest);
        expect(htmlPaths(state.drain())).toEqual(["next.html"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "ends at once when its caller is interrupted, whatever the read is doing",
    () =>
      Effect.gen(function* () {
        const { ingest } = yield* sessionWith(
          Effect.uninterruptible(Effect.never),
        );
        changed(ingest, [{ change: "add", path: "stuck.html" }]);
        const waiting = yield* Effect.forkChild(settle(ingest));
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(waiting);
        expect(Exit.hasInterrupts(yield* Fiber.await(waiting))).toBe(true);
      }).pipe(Effect.scoped),
  );
});
