import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { MAX_BOARD_HELD_TASKS } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, vi } from "vitest";

import {
  listSessionsWithAttention,
  showSessionHolding,
} from "../../session/application/index.js";
import {
  listSessions,
  showSession,
} from "../../session/storage/record/index.js";
import type { BoardCaller } from "../contract/index.js";
import type { BoardStore } from "../store/index.js";
import {
  AT,
  boardDatabase,
  boardStore,
  claimResult,
  codeOf,
  expectMethod,
  insertSession,
  OPERATOR,
  OTHER_WORKSPACE,
  send,
  sessionCaller,
  WORKSPACE,
} from "../testing/store.js";

import { HELD_SELECT } from "./reads.js";

/** A second Workspace of the first Project, beside `WORKSPACE`. */
const SIBLING_WORKSPACE = "workspace_03";

const opened: (() => void)[] = [];
afterEach(() => {
  opened.splice(0).forEach((close) => {
    close();
  });
});

/**
 * The board writes through one connection and the Session reads through
 * another, as two Nodes over one database would.
 */
const setup = () => {
  const fixture = boardDatabase();
  opened.push(fixture.close);
  fixture.database
    .prepare(
      `INSERT INTO workspaces(workspace_id, project_id, name, kind, state, revision, created_at, updated_at)
       VALUES (?, 'project_01', 'W', 'git-worktree', 'ready', 1, ?, ?)`,
    )
    .run(SIBLING_WORKSPACE, AT, AT);
  return {
    ...fixture,
    reader: fixture.open(),
    store: boardStore(fixture.database, "h"),
  };
};

let commands = 0;
const command = (): string => {
  commands += 1;
  return `command_held_${String(commands)}`;
};

const create = (
  store: BoardStore,
  text: string,
  workspaceId: string = WORKSPACE,
) =>
  Effect.map(
    send(store, OPERATOR, {
      method: "board.task.create",
      parameters: { commandId: command(), path: "dev", text, workspaceId },
    }),
    (result) => expectMethod(result, "board.task.create").task,
  );

const claim = (
  store: BoardStore,
  caller: BoardCaller,
  task: {
    readonly id: string;
    readonly leaseSeconds?: number;
    readonly revision: string;
  },
) =>
  Effect.map(
    send(store, caller, {
      method: "board.task.claim",
      parameters: {
        commandId: command(),
        expectedRevision: task.revision,
        ...(task.leaseSeconds === undefined
          ? {}
          : { leaseSeconds: task.leaseSeconds }),
        taskId: task.id,
      },
    }),
    claimResult,
  );

/** A Session claims new tasks one second apart, so each claim is newer than the last. */
const holdTasks = (
  store: BoardStore,
  holder: { readonly sessionId: string; readonly workspaceId?: string },
  titles: readonly string[],
) =>
  Effect.forEach(titles, (title) =>
    Effect.gen(function* () {
      const workspaceId = holder.workspaceId ?? WORKSPACE;
      const task = yield* create(store, `${title}\nDetails.`, workspaceId);
      const claimed = yield* claim(
        store,
        sessionCaller(holder.sessionId, workspaceId),
        task,
      );
      yield* TestClock.adjust("1 second");
      return claimed;
    }),
  );

/** The `session.list` projection over one connection: its stored page, then the board's held tasks. */
const listed = (database: DatabaseSync, projectId = "project_01") =>
  Effect.map(
    listSessionsWithAttention(
      {
        heldTasks: boardStore(database, "r").heldTasks,
        listSessions: (parameters, attention) =>
          Effect.sync(() => listSessions(database, parameters, attention)),
      },
      { projectId },
    ),
    (page) =>
      new Map(
        page.items.map((session) => [
          session.id,
          { count: session.heldTaskCount, tasks: session.heldTasks },
        ]),
      ),
  );

/** The `session.show` projection over one connection. */
const shown = (database: DatabaseSync, sessionId: string) =>
  Effect.map(
    showSessionHolding(
      {
        board: boardStore(database, "r"),
        listRemoteChildren: () => Effect.succeed([]),
        showSession: (id) => Effect.sync(() => showSession(database, id)),
      },
      { sessionId },
    ),
    ({ session }) => ({
      count: session.heldTaskCount,
      tasks: session.heldTasks,
    }),
  );

const list = (
  store: BoardStore,
  parameters: {
    readonly inProjectId?: string;
    readonly projectId?: string;
    readonly sessionId?: string;
    readonly state?: "ready";
    readonly workspaceId?: string;
  },
  caller: BoardCaller = OPERATOR,
) =>
  Effect.map(
    send(store, caller, { method: "board.task.list", parameters }),
    (result) =>
      expectMethod(result, "board.task.list").items.map((task) => task.id),
  );

describe("the board tasks a Session holds", () => {
  it.effect(
    "lists 0, 1 and 3 held tasks in session list and show, newest claim first",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        ["session_none", "session_one", "session_three"].forEach((id) => {
          insertSession(fixture.database, id);
        });
        const [one] = yield* holdTasks(
          fixture.store,
          { sessionId: "session_one" },
          ["Solo"],
        );
        const three = yield* holdTasks(
          fixture.store,
          { sessionId: "session_three" },
          ["First", "Second", "Third"],
        );
        const expected = (claimed: typeof three, titles: readonly string[]) =>
          claimed
            .map(({ task }, index) => ({
              claimedAt: task.claim?.claimedAt,
              id: task.id,
              leaseExpiresAt: task.claim?.leaseExpiresAt,
              state: "claimed",
              title: titles[index],
            }))
            .toReversed();
        const holding = new Map([
          ["session_none", { count: 0, tasks: [] }],
          [
            "session_one",
            {
              count: 1,
              tasks: expected(one === undefined ? [] : [one], ["Solo"]),
            },
          ],
          [
            "session_three",
            { count: 3, tasks: expected(three, ["First", "Second", "Third"]) },
          ],
        ]);
        expect(yield* listed(fixture.reader)).toEqual(holding);
        expect(
          new Map(
            yield* Effect.forEach([...holding.keys()], (id) =>
              Effect.map(
                shown(fixture.reader, id),
                (held) => [id, held] as const,
              ),
            ),
          ),
        ).toEqual(holding);
      }),
  );

  it.effect(
    "drops completed, released, lapsed and lost claims, and every claim of an ended Session",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        insertSession(fixture.database, "session_01");
        insertSession(fixture.database, "session_02");
        const worker = sessionCaller("session_01");
        const tasks = yield* Effect.forEach(
          ["Done", "Given back", "Lapsed", "Kept"],
          (title) => create(fixture.store, title),
        );
        const [done, given, lapsed, kept] = yield* Effect.forEach(
          tasks,
          (task, index) =>
            claim(fixture.store, worker, {
              ...task,
              leaseSeconds: [3600, 3600, 30, 3600][index] ?? 3600,
            }),
        );
        if (
          done === undefined ||
          given === undefined ||
          lapsed === undefined ||
          kept === undefined
        )
          return yield* Effect.die("Expected four claims.");
        const settle = (
          method: "board.task.complete" | "board.task.release",
          held: typeof done,
        ) =>
          send(fixture.store, worker, {
            method,
            parameters: {
              claimToken: held.claimToken,
              commandId: command(),
              expectedRevision: held.task.revision,
              taskId: held.task.id,
            },
          });
        yield* settle("board.task.complete", done);
        yield* settle("board.task.release", given);
        expect((yield* shown(fixture.reader, "session_01")).count).toBe(2);
        yield* TestClock.adjust("31 seconds");
        expect(yield* shown(fixture.reader, "session_01")).toEqual({
          count: 1,
          tasks: [expect.objectContaining({ id: kept.task.id })],
        });
        const shownLapsed = expectMethod(
          yield* send(fixture.store, OPERATOR, {
            method: "board.task.show",
            parameters: { taskId: lapsed.task.id },
          }),
          "board.task.show",
        );
        yield* claim(
          fixture.store,
          sessionCaller("session_02"),
          shownLapsed.task,
        );
        expect((yield* listed(fixture.reader)).get("session_01")).toEqual({
          count: 1,
          tasks: [expect.objectContaining({ id: kept.task.id })],
        });
        expect((yield* listed(fixture.reader)).get("session_02")).toEqual({
          count: 1,
          tasks: [expect.objectContaining({ id: lapsed.task.id })],
        });
        fixture.database
          .prepare(
            "UPDATE sessions SET state = 'stopped', revision = 2 WHERE session_id = ?",
          )
          .run("session_01");
        expect(yield* shown(fixture.reader, "session_01")).toEqual({
          count: 0,
          tasks: [],
        });
        fixture.database
          .prepare(
            "UPDATE sessions SET state = 'running', revision = 3 WHERE session_id = ?",
          )
          .run("session_01");
        expect((yield* listed(fixture.reader)).get("session_01")).toEqual({
          count: 0,
          tasks: [],
        });
      }),
  );

  it.effect(
    "lists the newest claims up to the bound and counts every one past it",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        insertSession(fixture.database, "session_01");
        const titles = Array.from(
          { length: MAX_BOARD_HELD_TASKS + 2 },
          (_, index) => `Task ${String(index + 1)}`,
        );
        const claims = yield* holdTasks(
          fixture.store,
          { sessionId: "session_01" },
          titles,
        );
        const { count, tasks } = yield* shown(fixture.reader, "session_01");
        expect(count).toBe(MAX_BOARD_HELD_TASKS + 2);
        expect(tasks?.map((task) => task.id)).toEqual(
          claims
            .slice(2)
            .map(({ task }) => task.id)
            .toReversed(),
        );
      }),
  );

  it.effect(
    "reads every listed Session's held tasks through the claimant index",
    () =>
      Effect.sync(() => {
        const fixture = setup();
        const plan = fixture.reader
          .prepare(`EXPLAIN QUERY PLAN ${HELD_SELECT}`)
          .all({ most: 1, now: AT, sessionIds: "[]" })
          .map((row) => Object.values(row).join(" "));
        expect(plan.join("\n")).toContain("board_tasks_claimant_session");
      }),
  );

  it.effect("reads every listed Session's held tasks in one statement", () =>
    Effect.gen(function* () {
      const fixture = setup();
      ["session_01", "session_02", "session_03"].forEach((id) => {
        insertSession(fixture.database, id);
      });
      yield* holdTasks(fixture.store, { sessionId: "session_01" }, ["One"]);
      yield* holdTasks(fixture.store, { sessionId: "session_03" }, ["Three"]);
      const prepare = vi.spyOn(fixture.reader, "prepare");
      const held = yield* listed(fixture.reader);
      expect([...held.values()].map(({ count }) => count)).toEqual([1, 0, 1]);
      expect(
        prepare.mock.calls.filter(([sql]) => sql === HELD_SELECT),
      ).toHaveLength(1);
    }),
  );

  it.effect("leaves the stored Session read without the board", () =>
    Effect.sync(() => {
      const fixture = setup();
      insertSession(fixture.database, "session_01");
      const prepare = vi.spyOn(fixture.reader, "prepare");
      const { session } = showSession(fixture.reader, "session_01");
      const page = listSessions(
        fixture.reader,
        { projectId: "project_01" },
        { now: AT, stalledSessionIds: [] },
      );
      expect([session, ...page.items]).toEqual([
        expect.not.objectContaining({ heldTaskCount: expect.anything() }),
        expect.not.objectContaining({ heldTaskCount: expect.anything() }),
      ]);
      expect(
        prepare.mock.calls.filter(([sql]) => sql.includes("board_")),
      ).toEqual([]);
    }),
  );
});

const ids = (
  claims: readonly { readonly task: { readonly id: string } }[],
): readonly string[] => claims.map(({ task }) => task.id);

/** Two Sessions in `WORKSPACE`, one in a sibling Workspace of the Project and one in another Project. */
const holders = (fixture: ReturnType<typeof setup>) =>
  Effect.gen(function* () {
    insertSession(fixture.database, "session_a");
    insertSession(fixture.database, "session_b");
    insertSession(fixture.database, "session_c", SIBLING_WORKSPACE);
    insertSession(fixture.database, "session_d", OTHER_WORKSPACE);
    const unheld = yield* create(fixture.store, "Nobody holds it");
    const a = ids(
      yield* holdTasks(fixture.store, { sessionId: "session_a" }, ["A1", "A2"]),
    );
    const b = ids(
      yield* holdTasks(fixture.store, { sessionId: "session_b" }, ["B1"]),
    );
    const c = ids(
      yield* holdTasks(
        fixture.store,
        { sessionId: "session_c", workspaceId: SIBLING_WORKSPACE },
        ["C1"],
      ),
    );
    const d = ids(
      yield* holdTasks(
        fixture.store,
        { sessionId: "session_d", workspaceId: OTHER_WORKSPACE },
        ["D1"],
      ),
    );
    const operatorClaim = yield* claim(
      fixture.store,
      OPERATOR,
      yield* create(fixture.store, "A person holds it"),
    );
    return { a, b, c, d, operator: operatorClaim.task.id, unheld: unheld.id };
  });

describe("board task list by holder", () => {
  it.effect(
    "filters by Session and by Project, alone and together, and never lists another Session's task",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const held = yield* holders(fixture);
        expect(yield* list(fixture.store, { sessionId: "session_a" })).toEqual(
          held.a,
        );
        expect(
          yield* list(fixture.store, {
            sessionId: "session_a",
            workspaceId: WORKSPACE,
          }),
        ).toEqual(held.a);
        expect(yield* list(fixture.store, { projectId: "project_01" })).toEqual(
          [...held.a, ...held.b, ...held.c],
        );
        expect(
          yield* list(fixture.store, {
            projectId: "project_01",
            workspaceId: WORKSPACE,
          }),
        ).toEqual([...held.a, ...held.b]);
        expect(
          yield* list(fixture.store, {
            projectId: "project_01",
            sessionId: "session_c",
          }),
        ).toEqual(held.c);
        expect(
          yield* list(fixture.store, {
            projectId: "project_01",
            sessionId: "session_d",
          }),
        ).toEqual([]);
        expect(
          yield* list(fixture.store, {
            sessionId: "session_c",
            workspaceId: WORKSPACE,
          }),
        ).toEqual([]);
        expect(
          yield* list(fixture.store, { sessionId: "session_none" }),
        ).toEqual([]);
        expect(yield* list(fixture.store, { workspaceId: WORKSPACE })).toEqual([
          held.unheld,
          ...held.a,
          ...held.b,
          held.operator,
        ]);
      }),
  );

  it.effect(
    "lists every task of a Project's Workspaces by inProjectId, held or not, and none of another Project's",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const held = yield* holders(fixture);
        expect(
          yield* list(fixture.store, { inProjectId: "project_01" }),
        ).toEqual([
          held.unheld,
          ...held.a,
          ...held.b,
          ...held.c,
          held.operator,
        ]);
        expect(
          yield* list(fixture.store, {
            inProjectId: "project_01",
            state: "ready",
          }),
        ).toEqual([held.unheld]);
        expect(
          yield* list(fixture.store, { inProjectId: "project_02" }),
        ).toEqual(held.d);
        expect(
          yield* list(
            fixture.store,
            { inProjectId: "project_01" },
            sessionCaller("session_a"),
          ),
        ).toEqual([held.unheld, ...held.a, ...held.b, held.operator]);
      }),
  );

  it.effect("keeps a Session's holder list inside its own Workspace", () =>
    Effect.gen(function* () {
      const fixture = setup();
      const held = yield* holders(fixture);
      const worker = sessionCaller("session_a");
      expect(
        yield* list(fixture.store, { projectId: "project_01" }, worker),
      ).toEqual([...held.a, ...held.b]);
      expect(
        yield* list(fixture.store, { sessionId: "session_b" }, worker),
      ).toEqual(held.b);
      expect(
        yield* list(fixture.store, { sessionId: "session_c" }, worker),
      ).toEqual([]);
      expect(
        yield* list(fixture.store, { projectId: "project_02" }, worker),
      ).toEqual([]);
      expect(
        yield* codeOf(
          list(
            fixture.store,
            { sessionId: "session_c", workspaceId: SIBLING_WORKSPACE },
            worker,
          ),
        ),
      ).toBe("role_denied");
    }),
  );
});
