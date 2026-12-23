import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect } from "vitest";

import {
  codeOf,
  insertSession,
  OTHER_WORKSPACE,
  refusalOf,
  sessionCaller,
  WORKSPACE,
} from "../testing/store.js";
import {
  closeOpened,
  createTask,
  person,
  posted,
  readPages,
  readPath,
  replied,
  setup,
  showTask,
  showThread,
} from "../testing/thread.js";

afterEach(closeOpened);

describe("reading a path", () => {
  it.effect(
    "matches whole segments, so dev covers dev/api and not devops",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const development = yield* posted(fixture.store, { path: "dev" });
        const api = yield* posted(fixture.store, { path: "dev/api" });
        yield* posted(fixture.store, { path: "devops" });
        yield* posted(fixture.store, { path: "ops" });
        const result = yield* readPath(fixture.store, { path: "dev" });
        expect(result.items.map(({ id }) => id).toSorted()).toEqual(
          [development.thread.id, api.thread.id].toSorted(),
        );
        const narrow = yield* readPath(fixture.store, { path: "dev/api" });
        expect(narrow.items.map(({ id }) => id)).toEqual([api.thread.id]);
      }),
  );

  it.effect(
    "lists the newest activity first with an excerpt, a state and a count",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const first = yield* posted(fixture.store, {
          text: `${"A long first line. ".repeat(10)}\nSecond line.`,
        });
        const second = yield* posted(fixture.store, { text: "Second thread." });
        const task = yield* createTask(fixture.store);
        yield* TestClock.adjust("5 seconds");
        yield* replied(fixture.store, first.thread.id);
        yield* replied(fixture.store, first.thread.id);
        const result = yield* readPath(fixture.store, { path: "dev" });
        expect(result.items.map(({ id }) => id)).toEqual([
          first.thread.id,
          task.id,
          second.thread.id,
        ]);
        const [head, ...rest] = result.items;
        expect(head).toMatchObject({
          author: person,
          lastActivityAt: "1970-01-01T00:00:05.000Z",
          path: "dev",
          replyCount: 2,
          schemaVersion: "maia.board/v1",
          workspaceId: WORKSPACE,
        });
        expect(head?.state).toBeUndefined();
        expect(head?.excerpt.length).toBeLessThanOrEqual(120);
        expect(head?.excerpt.startsWith("A long first line.")).toBe(true);
        expect(head?.excerpt).not.toContain("Second line.");
        expect(rest.map(({ state }) => state)).toEqual(["ready", undefined]);
        expect(rest.map(({ replyCount }) => replyCount)).toEqual([0, 0]);
      }),
  );

  it.effect("moves a thread to the top when it gets a reply", () =>
    Effect.gen(function* () {
      const fixture = setup();
      const old = yield* posted(fixture.store);
      yield* posted(fixture.store);
      const newest = yield* posted(fixture.store);
      expect(
        (yield* readPath(fixture.store, { path: "dev" })).items[0]?.id,
      ).toBe(newest.thread.id);
      yield* replied(fixture.store, old.thread.id);
      expect(
        (yield* readPath(fixture.store, { path: "dev" })).items[0]?.id,
      ).toBe(old.thread.id);
    }),
  );

  it.effect(
    "pages by cursor without a repeat or a gap and refuses a cursor it never issued",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const threads = yield* Effect.forEach([1, 2, 3, 4, 5], () =>
          posted(fixture.store),
        );
        const pages = yield* readPages((cursor) =>
          readPath(fixture.store, {
            ...(cursor === undefined ? {} : { afterCursor: cursor }),
            limit: 2,
            path: "dev",
          }),
        );
        expect(pages.every((page) => page.items.length <= 2)).toBe(true);
        expect(pages).toHaveLength(3);
        expect(pages.flatMap((page) => page.items.map(({ id }) => id))).toEqual(
          threads.map(({ thread }) => thread.id).toReversed(),
        );
        expect(
          yield* codeOf(
            readPath(fixture.store, {
              afterCursor: "not-a-cursor",
              path: "dev",
            }),
          ),
        ).toBe("resource_not_found");
      }),
  );

  it.effect(
    "never repeats a thread in a walk, and shows a thread that got a reply mid-walk on the next read from the top",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const threads = yield* Effect.forEach([1, 2, 3, 4, 5], () =>
          posted(fixture.store),
        );
        const ids = threads.map(({ thread }) => thread.id);
        const oldest = ids.at(0);
        const newest = ids.at(-1);
        const first = yield* readPath(fixture.store, { limit: 2, path: "dev" });
        expect(first.nextCursor).toBeDefined();
        // An unread thread and a read one both get a reply, and move above the cursor.
        yield* replied(fixture.store, oldest ?? "");
        yield* replied(fixture.store, newest ?? "");
        const second = yield* readPath(fixture.store, {
          afterCursor: first.nextCursor ?? "",
          limit: 2,
          path: "dev",
        });
        const walked = [...first.items, ...second.items].map(({ id }) => id);
        expect(new Set(walked).size).toBe(walked.length);
        expect(walked).not.toContain(oldest);
        const fresh = yield* readPath(fixture.store, { path: "dev" });
        expect(fresh.items.map(({ id }) => id)).toEqual([
          newest,
          oldest,
          ...threads
            .slice(1, 4)
            .map(({ thread }) => thread.id)
            .toReversed(),
        ]);
      }),
  );

  it.effect(
    "reads an empty Workspace as empty and refuses an unknown one as a post does",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        expect((yield* readPath(fixture.store, { path: "dev" })).items).toEqual(
          [],
        );
        expect(
          yield* refusalOf(
            readPath(fixture.store, {
              path: "dev",
              workspaceId: "workspace_99",
            }),
          ),
        ).toEqual({
          code: "resource_not_found",
          message: "The Workspace was not found.",
        });
        insertSession(fixture.database, "session_01");
        expect(
          (yield* refusalOf(
            readPath(fixture.store, {
              caller: sessionCaller("session_01"),
              path: "dev",
              workspaceId: "workspace_99",
            }),
          )).code,
        ).toBe("role_denied");
      }),
  );

  it.effect(
    "reads a Run ledger thread and a task with the state each has",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        fixture.database.exec(`
        INSERT INTO run_ledgers(run_id, workspace_id, task_count, created_at)
          VALUES ('run_01', '${WORKSPACE}', 1, '2026-11-23T09:00:00.000Z');
        INSERT INTO run_ledger_tasks(task_id, run_id, client_key, objective, revision, created_at, updated_at)
          VALUES ('task_ledger', 'run_01', 'a', 'Plan the work.', 1, '2026-11-23T09:00:00.000Z', '2026-11-23T09:00:00.000Z');`);
        const result = yield* readPath(fixture.store, { path: "runs" });
        expect(result.items).toMatchObject([
          { excerpt: "Plan the work.", id: "task_ledger", state: "ready" },
        ]);
        expect(result.items[0]?.author).toBeUndefined();
      }),
  );

  it.effect(
    "keeps a Session in its own Workspace and an agent name off access",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        insertSession(fixture.database, "session_01");
        const worker = sessionCaller("session_01");
        const own = yield* posted(fixture.store, { caller: worker });
        yield* posted(fixture.store, { workspaceId: OTHER_WORKSPACE });
        const seen = yield* readPath(fixture.store, {
          as: "admin",
          caller: worker,
          path: "dev",
        });
        expect(seen.items.map(({ id }) => id)).toEqual([own.thread.id]);
        expect(seen.actor).toEqual({
          agent: "admin",
          kind: "session",
          sessionId: "session_01",
          via: person,
        });
        expect(
          yield* codeOf(
            readPath(fixture.store, {
              as: "admin",
              caller: worker,
              path: "dev",
              workspaceId: OTHER_WORKSPACE,
            }),
          ),
        ).toBe("role_denied");
        const operator = yield* readPath(fixture.store, {
          as: "planner",
          path: "dev",
        });
        expect(operator.actor).toEqual({
          agent: "planner",
          kind: "session",
          via: person,
        });
        expect((yield* readPath(fixture.store, { path: "dev" })).actor).toEqual(
          person,
        );
      }),
  );
});

describe("showing a task", () => {
  it.effect(
    "pages the task's messages as a thread's, with the reply count, past the first 100",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const task = yield* createTask(fixture.store);
        yield* Effect.forEach(
          Array.from({ length: 120 }, (_, index) => index + 1),
          (number) =>
            replied(fixture.store, task.id, {
              text: `Reply ${String(number)}.`,
            }),
        );
        const whole = yield* readPages((cursor) =>
          showTask(fixture.store, task.id, {
            ...(cursor === undefined ? {} : { afterCursor: cursor }),
          }),
        );
        expect(whole.map(({ messages }) => messages.length)).toEqual([100, 21]);
        expect(whole.map(({ replyCount }) => replyCount)).toEqual([120, 120]);
        expect(whole[0]?.nextCursor).toBeDefined();
        expect(whole[1]?.nextCursor).toBeUndefined();
        expect(whole[1]?.messages.at(-1)?.text).toBe("Reply 120.");
        const small = yield* readPages(
          (cursor) =>
            showTask(fixture.store, task.id, {
              ...(cursor === undefined ? {} : { afterCursor: cursor }),
              limit: 50,
            }),
          5,
        );
        expect(small.map(({ messages }) => messages.length)).toEqual([
          50, 50, 21,
        ]);
        // One implementation: a thread's show and a task's show page alike.
        const thread = yield* readPages(
          (cursor) =>
            showThread(fixture.store, task.id, {
              ...(cursor === undefined ? {} : { afterCursor: cursor }),
              limit: 50,
            }),
          5,
        );
        expect(
          small.map(({ messages, nextCursor }) => ({ messages, nextCursor })),
        ).toEqual(
          thread.map(({ messages, nextCursor }) => ({ messages, nextCursor })),
        );
        expect(small[0]?.messages[0]?.id).toBe(task.id);
        expect(
          yield* codeOf(
            showTask(fixture.store, task.id, { afterCursor: "not-a-cursor" }),
          ),
        ).toBe("resource_not_found");
      }),
  );

  it.effect("counts no replies on a task nobody answered", () =>
    Effect.gen(function* () {
      const fixture = setup();
      const task = yield* createTask(fixture.store);
      const shown = yield* showTask(fixture.store, task.id);
      expect(shown.replyCount).toBe(0);
      expect(shown.messages).toHaveLength(1);
      expect(shown.nextCursor).toBeUndefined();
    }),
  );
});

describe("showing a thread", () => {
  it.effect(
    "lists every message in order with its author as agent via principal",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        insertSession(fixture.database, "session_01");
        const root = yield* posted(fixture.store, { as: "planner" });
        const first = yield* replied(fixture.store, root.thread.id, {
          as: "reviewer",
          text: "One.",
        });
        const second = yield* replied(fixture.store, root.thread.id, {
          caller: sessionCaller("session_01"),
          text: "Two.",
        });
        const third = yield* replied(fixture.store, root.thread.id, {
          text: "Three.",
        });
        const shown = yield* showThread(fixture.store, root.thread.id, {
          as: "planner",
        });
        expect(shown.messages.map(({ id }) => id)).toEqual([
          root.message.id,
          first.message.id,
          second.message.id,
          third.message.id,
        ]);
        expect(shown.messages.map(({ author }) => author)).toEqual([
          { agent: "planner", kind: "session", via: person },
          { agent: "reviewer", kind: "session", via: person },
          {
            agent: "worker",
            kind: "session",
            sessionId: "session_01",
            via: person,
          },
          person,
        ]);
        expect(shown.thread).toMatchObject({
          id: root.thread.id,
          replyCount: 3,
        });
        expect(shown.actor).toEqual({
          agent: "planner",
          kind: "session",
          via: person,
        });
        expect(shown.nextCursor).toBeUndefined();
      }),
  );

  it.effect("pages the messages by cursor", () =>
    Effect.gen(function* () {
      const fixture = setup();
      const root = yield* posted(fixture.store);
      yield* Effect.forEach(["One.", "Two.", "Three."], (text) =>
        replied(fixture.store, root.thread.id, { text }),
      );
      const pages = yield* readPages(
        (cursor) =>
          showThread(fixture.store, root.thread.id, {
            ...(cursor === undefined ? {} : { afterCursor: cursor }),
            limit: 3,
          }),
        5,
      );
      expect(
        pages.map(({ messages }) => messages.map(({ text }) => text)),
      ).toEqual([["Plan the release.", "One.", "Two."], ["Three."]]);
      expect(pages[1]?.nextCursor).toBeUndefined();
      expect(
        yield* codeOf(
          showThread(fixture.store, root.thread.id, {
            afterCursor: "not-a-cursor",
          }),
        ),
      ).toBe("resource_not_found");
    }),
  );

  it.effect(
    "refuses an unknown thread and another Workspace's thread for a Session",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        insertSession(fixture.database, "session_01");
        expect(yield* codeOf(showThread(fixture.store, "thread_missing"))).toBe(
          "resource_not_found",
        );
        const other = yield* posted(fixture.store, {
          workspaceId: OTHER_WORKSPACE,
        });
        expect(
          yield* codeOf(
            showThread(fixture.store, other.thread.id, {
              as: "admin",
              caller: sessionCaller("session_01"),
            }),
          ),
        ).toBe("resource_not_found");
        expect(
          (yield* showThread(fixture.store, other.thread.id)).thread.id,
        ).toBe(other.thread.id);
      }),
  );
});
