import type { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { afterEach, describe, expect, vi } from "vitest";

import {
  makeGithubDatabaseOperations,
  reconcileBoardOf,
} from "../../github/index.js";
import { makeGoalDatabaseOperations } from "../../goal/index.js";
import { makePreviewProofs } from "../../session/preview-proof/index.js";
import { sqlitePolicy } from "../../storage/schema/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import {
  delegateServices,
  delegateSessions,
  delegateTask,
} from "../testing/delegate.js";
import { AT, insertSession, sessionCaller } from "../testing/store.js";
import { claimTask, createTask, showTask } from "../testing/task.js";
import { closeOpened, setup } from "../testing/thread.js";

afterEach(closeOpened);

/** An active GitHub App Connection, `githubconn_app`, at revision 1. */
const insertApp = (database: DatabaseSync): void => {
  database
    .prepare(
      `INSERT INTO github_connections(connection_id, name, app_id,
        installation_id, state, revision, created_at, updated_at)
      VALUES ('githubconn_app', 'example-org', 1, 1, 'active', 1, ?, ?)`,
    )
    .run(AT, AT);
};

/** The Node operator the GitHub and goal operations act for. */
const OPERATOR_ID = "actor_local_user";
const url = (number: number) =>
  `https://github.com/example/app/pull/${String(number)}`;

/** One task the operator delegated to `session_d1`, with the real GitHub and goal operations over the same database. */
const delegated = Effect.gen(function* () {
  const { database, store } = setup();
  const { sessions } = delegateSessions(database);
  const services = delegateServices(store, sessions);
  const task = yield* createTask(store);
  yield* delegateTask(services, task);
  let next = 0;
  const github = makeGithubDatabaseOperations({
    database,
    makeId: Effect.sync(() => String(++next).padStart(4, "0")),
    semaphore: yield* Semaphore.make(1),
  });
  const goals = makeGoalDatabaseOperations({
    database,
    previewProofs: makePreviewProofs(),
    semaphore: yield* Semaphore.make(1),
  });
  const link = (
    number: number,
    sessionId = "session_d1",
    connectionId?: string,
  ) =>
    Effect.map(
      github.executeGithubRequest(OPERATOR_ID, {
        method: "pr.link",
        parameters: {
          commandId: `command_link_${String(number)}`,
          ...(connectionId === undefined ? {} : { connectionId }),
          number,
          repository: "example/app",
          sessionId,
        },
      }),
      () =>
        database
          .prepare(
            "SELECT link_id AS linkId, watching FROM pr_links WHERE number = ?",
          )
          .get(number) ?? {},
    );
  const observe = (linkId: unknown, state: "closed" | "merged" | "open") =>
    github.recordPrObservation(String(linkId), {
      observation: {
        checks: { failed: 0, passed: 1, pending: 0 },
        headSeenAt: AT,
        headSha: "a".repeat(40),
        mergeable: "mergeable",
        observedAt: AT,
        state,
      },
    });
  const goal = (state: "done" | "failed", sessionId = "session_d1") =>
    Effect.andThen(
      goals.executeGoalRequest(OPERATOR_ID, {
        method: "goal.set",
        parameters: {
          commandId: `command_set_${sessionId}`,
          sessionId,
          text: "Ship the slice.",
        },
      }),
      goals.executeGoalRequest(OPERATOR_ID, {
        method: "goal.transition",
        parameters: {
          commandId: `command_${state}_${sessionId}`,
          expectedRevision: "1",
          sessionId,
          state,
        },
      }),
    );
  /** A person's watch of the link, which needs room among the links a poll reads. */
  const watch = (linkId: unknown) =>
    github.executeGithubRequest(OPERATOR_ID, {
      method: "pr.watch",
      parameters: {
        allowedAuthors: [],
        commandId: `command_watch_${String(linkId)}`,
        expectedRevision: "1",
        linkId: String(linkId),
        watching: true,
      },
    });
  const polled = Effect.map(github.listWatchedPrLinks, (links) =>
    links.map(({ link }) => link.number),
  );
  const activity = () =>
    Number(
      database
        .prepare(
          "SELECT count(*) AS n FROM board_task_activity WHERE task_id = ?",
        )
        .get(task.id)?.n,
    );
  return {
    activity,
    database,
    github,
    goal,
    link,
    observe,
    polled,
    services,
    show: () => showTask(store, task.id),
    store,
    task,
    watch,
  };
});

describe("a delegated task follows its Session's pull requests and goal", () => {
  it.effect(
    "a link joins the polled links, unwatched, and puts the task in review once; its merge completes it once and readies what waits on it",
    () =>
      Effect.gen(function* () {
        const { activity, link, observe, polled, show, store, task } =
          yield* delegated;
        const dependent = yield* createTask(store, { needs: [task.id] });
        const linked = yield* link(7);
        expect(linked).toMatchObject({ watching: 0 });
        expect(yield* polled).toEqual([7]);
        expect(yield* show()).toMatchObject({ state: "in_review" });
        const inReview = activity();
        yield* observe(linked.linkId, "open");
        expect(activity()).toBe(inReview);
        yield* observe(linked.linkId, "merged");
        const done = yield* show();
        expect(done).toMatchObject({
          result: `pr:${url(7)}`,
          state: "completed",
        });
        expect(done.claim).toBeUndefined();
        expect((yield* showTask(store, dependent.id)).state).toBe("ready");
        const completed = activity();
        yield* observe(linked.linkId, "merged");
        expect(activity()).toBe(completed);
      }),
  );

  it.effect(
    "a closed pull request leaves the task in review while another is open, and that one's merge completes it",
    () =>
      Effect.gen(function* () {
        const { link, observe, show } = yield* delegated;
        const first = yield* link(7);
        const second = yield* link(8);
        yield* observe(first.linkId, "closed");
        expect((yield* show()).state).toBe("in_review");
        yield* observe(second.linkId, "merged");
        expect(yield* show()).toMatchObject({
          result: `pr:${url(8)}`,
          state: "completed",
        });
      }),
  );

  it.effect(
    "a goal done during review completes the task when its last pull request closes",
    () =>
      Effect.gen(function* () {
        const { goal, link, observe, show } = yield* delegated;
        const linked = yield* link(7);
        yield* goal("done");
        expect((yield* show()).state).toBe("in_review");
        yield* observe(linked.linkId, "closed");
        expect(yield* show()).toMatchObject({
          result: "goal done",
          state: "completed",
        });
      }),
  );

  it.effect(
    "an unlinked pull request returns the task to its Session, and a failed goal blocks it",
    () =>
      Effect.gen(function* () {
        const { github, goal, link, show } = yield* delegated;
        const linked = yield* link(7);
        yield* github.executeGithubRequest(OPERATOR_ID, {
          method: "pr.unlink",
          parameters: {
            commandId: "command_unlink",
            expectedRevision: "1",
            linkId: String(linked.linkId),
          },
        });
        expect((yield* show()).state).toBe("claimed");
        yield* goal("failed");
        const blocked = yield* show();
        expect(blocked.state).toBe("blocked");
        expect(blocked.claim).toBeUndefined();
      }),
  );

  it.effect(
    "an ended Session's task stays as it reads, blocked, when its pull request closes, and completes on a merge",
    () =>
      Effect.gen(function* () {
        const { activity, database, link, observe, show, task } =
          yield* delegated;
        const first = yield* link(7);
        const second = yield* link(8);
        database
          .prepare(
            "UPDATE board_tasks SET claimant_session_ended = 1 WHERE thread_id = ?",
          )
          .run(task.id);
        const before = activity();
        yield* observe(first.linkId, "closed");
        yield* observe(second.linkId, "closed");
        expect(activity()).toBe(before);
        expect((yield* show()).state).toBe("blocked");
        yield* observe(second.linkId, "merged");
        expect((yield* show()).state).toBe("completed");
      }),
  );

  it.effect(
    "keeps the task claimed for a link past the host's poll cap, which the poll never reads",
    () =>
      Effect.gen(function* () {
        const { link, polled, services, show, store } = yield* delegated;
        yield* Effect.forEach([1, 2, 3, 4], (number) =>
          Effect.gen(function* () {
            yield* delegateTask(services, yield* createTask(store));
            yield* link(number, `session_d${String(number + 1)}`);
          }),
        );
        yield* link(7);
        expect(yield* polled).toEqual([1, 2, 3, 4]);
        expect((yield* show()).state).toBe("claimed");
      }),
  );

  it.effect(
    "never takes a person's room: a watch succeeds while delegated Sessions link 15 pull requests, and polls first",
    () =>
      Effect.gen(function* () {
        const { database, link, polled, services, store, watch } =
          yield* delegated;
        yield* delegateTask(services, yield* createTask(store));
        yield* delegateTask(services, yield* createTask(store));
        yield* Effect.forEach(
          Array.from({ length: 15 }, (_, index) => index + 1),
          (number) => link(number, `session_d${String(Math.ceil(number / 5))}`),
        );
        insertSession(database, "session_01");
        const watched = yield* link(20, "session_01");
        yield* watch(watched.linkId);
        expect(yield* polled).toEqual([20, 1, 2, 3]);
      }),
  );

  it.effect(
    "cuts host links at the host's cap before the Node's, so a link through an App polls after 15 older host links",
    () =>
      Effect.gen(function* () {
        const { database, link, polled, services, store } = yield* delegated;
        yield* delegateTask(services, yield* createTask(store));
        yield* delegateTask(services, yield* createTask(store));
        yield* Effect.forEach(
          Array.from({ length: 15 }, (_, index) => index + 1),
          (number) => link(number, `session_d${String(Math.ceil(number / 5))}`),
        );
        insertApp(database);
        yield* delegateTask(services, yield* createTask(store));
        yield* link(16, "session_d4", "githubconn_app");
        expect(yield* polled).toEqual([1, 2, 3, 4, 16]);
      }),
  );

  it.effect(
    "settles a task whose pull request another Session's watch pushes out of the poll: a done goal completes it",
    () =>
      Effect.gen(function* () {
        const { database, goal, link, show, watch } = yield* delegated;
        insertSession(database, "session_01");
        insertSession(database, "session_02");
        yield* Effect.forEach([21, 22, 23], (number) =>
          Effect.flatMap(link(number, "session_01"), ({ linkId }) =>
            watch(linkId),
          ),
        );
        yield* link(7);
        yield* goal("done");
        expect((yield* show()).state).toBe("in_review");
        yield* watch((yield* link(24, "session_02")).linkId);
        expect(yield* show()).toMatchObject({
          result: "goal done",
          state: "completed",
        });
      }),
  );

  it.effect(
    "a poll settles a task whose pull request a change outside a link, a watch or a reading pushed out",
    () =>
      Effect.gen(function* () {
        const { database, goal, link, polled, show, watch } = yield* delegated;
        insertSession(database, "session_01");
        yield* Effect.forEach([21, 22, 23], (number) =>
          Effect.flatMap(link(number, "session_01"), ({ linkId }) =>
            watch(linkId),
          ),
        );
        yield* link(7);
        yield* goal("done");
        yield* link(24, "session_01");
        database
          .prepare("UPDATE pr_links SET watching = 1 WHERE number = 24")
          .run();
        expect((yield* show()).state).toBe("in_review");
        expect(yield* polled).toEqual([21, 22, 23, 24]);
        expect((yield* show()).state).toBe("completed");
      }),
  );

  it.effect(
    "a closed pull request gives up its poll slot, so the replacement is polled, puts the task in review, and its merge completes it",
    () =>
      Effect.gen(function* () {
        const { database, link, observe, polled, show, watch } =
          yield* delegated;
        insertSession(database, "session_01");
        yield* Effect.forEach([21, 22, 23], (number) =>
          Effect.flatMap(link(number, "session_01"), ({ linkId }) =>
            watch(linkId),
          ),
        );
        const first = yield* link(7);
        expect((yield* show()).state).toBe("in_review");
        yield* observe(first.linkId, "closed");
        expect((yield* show()).state).toBe("claimed");
        const replacement = yield* link(8);
        expect(yield* polled).toEqual([21, 22, 23, 8]);
        expect((yield* show()).state).toBe("in_review");
        yield* observe(replacement.linkId, "merged");
        expect(yield* show()).toMatchObject({
          result: `pr:${url(8)}`,
          state: "completed",
        });
      }),
  );

  it.effect(
    "leaves a lease claim alone, and a link of a Session without a delegated task out of the poll",
    () =>
      Effect.gen(function* () {
        const { database, link, polled, store } = yield* delegated;
        insertSession(database, "session_01");
        const task = yield* createTask(store);
        yield* claimTask(store, task, { caller: sessionCaller("session_01") });
        yield* link(9, "session_01");
        expect(yield* polled).toEqual([]);
        reconcileBoardOf(database, { at: AT });
        expect((yield* showTask(store, task.id)).state).toBe("claimed");
      }),
  );
});

/**
 * The task delegated to `session_d1` follows #7 through an App Connection;
 * another task waits on it. `revoke` revokes the Connection as
 * `connection.github.revoke` stores it.
 */
const throughApp = Effect.gen(function* () {
  const fixture = yield* delegated;
  const { database, link, store, task } = fixture;
  insertApp(database);
  const dependent = yield* createTask(store, { needs: [task.id] });
  const linked = yield* link(7, "session_d1", "githubconn_app");
  const revoke = Effect.sync(() =>
    database
      .prepare(
        "UPDATE github_connections SET state = 'revoked', revision = 2 WHERE connection_id = 'githubconn_app'",
      )
      .run(),
  );
  return {
    ...fixture,
    dependent: () => showTask(store, dependent.id),
    linked,
    revoke,
  };
});

describe("a revoked Connection supplies no reading", () => {
  it.effect(
    "discards a merge read before the revocation and delivered after it: the task stays claimed and its dependent waits",
    () =>
      Effect.gen(function* () {
        const { dependent, linked, observe, polled, revoke, show } =
          yield* throughApp;
        expect(yield* polled).toEqual([7]);
        expect((yield* show()).state).toBe("in_review");
        yield* revoke;
        expect(yield* polled).toEqual([]);
        expect((yield* show()).state).toBe("claimed");
        yield* observe(linked.linkId, "merged");
        expect((yield* show()).state).toBe("claimed");
        expect((yield* dependent()).state).toBe("waiting");
        expect(yield* polled).toEqual([]);
        expect((yield* show()).state).toBe("claimed");
      }),
  );

  it.effect("keeps a merge read while the Connection was active", () =>
    Effect.gen(function* () {
      const { dependent, linked, observe, polled, revoke, show } =
        yield* throughApp;
      yield* observe(linked.linkId, "merged");
      yield* revoke;
      expect(yield* polled).toEqual([]);
      expect(yield* show()).toMatchObject({
        result: `pr:${url(7)}`,
        state: "completed",
      });
      expect((yield* dependent()).state).toBe("ready");
    }),
  );
});

/**
 * Two delegated Sessions share the host's four poll slots: `merging` links
 * #11, which a person watches, and #20; `reviewing` links #21. A person's
 * Session watches #12. Each case runs with the two Session IDs both ways
 * round, since the outcome must not depend on which one sorts first.
 */
const sharing = ([merging, reviewing]: readonly [string, string]) =>
  Effect.gen(function* () {
    const fixture = yield* delegated;
    const { database, link, services, store, task, watch } = fixture;
    const other = yield* createTask(store);
    yield* delegateTask(services, other);
    const taskOf = (sessionId: string) =>
      sessionId === "session_d1" ? task.id : other.id;
    insertSession(database, "session_01");
    const merged = yield* link(11, merging);
    yield* watch(merged.linkId);
    yield* link(20, merging);
    yield* link(21, reviewing);
    yield* watch((yield* link(12, "session_01")).linkId);
    /** In one transaction: the links a poll reads and each task's state as the board settled it against them. */
    const settled = () =>
      inImmediateTransaction(database, () => ({
        polled: reconcileBoardOf(database, { at: AT }).map(
          ({ link: polledLink }) => polledLink.number,
        ),
        states: [taskOf(merging), taskOf(reviewing)].map((id) =>
          database
            .prepare("SELECT state FROM board_tasks WHERE thread_id = ?")
            .get(id),
        ),
      }));
    return {
      ...fixture,
      merged,
      merging: () => showTask(store, taskOf(merging)),
      reviewing: () => showTask(store, taskOf(reviewing)),
      settled,
    };
  });

const ORDERS = [
  ["session_d1", "session_d2"],
  ["session_d2", "session_d1"],
] as const;

describe("one pass settles every delegated task against one poll, whatever the Session order", () => {
  ORDERS.forEach((order) => {
    it.effect(
      `a merge releases its Session's slot before a done goal settles, so an open pull request keeps its task in review (${order[0]} merges)`,
      () =>
        Effect.gen(function* () {
          const {
            activity,
            database,
            goal,
            link,
            merged,
            merging,
            observe,
            polled,
            reviewing,
            settled,
          } = yield* sharing(order);
          yield* goal("done", order[1]);
          expect((yield* reviewing()).state).toBe("in_review");
          yield* link(13, "session_01");
          database
            .prepare("UPDATE pr_links SET watching = 1 WHERE number = 13")
            .run();
          yield* observe(merged.linkId, "merged");
          expect(yield* merging()).toMatchObject({
            result: `pr:${url(11)}`,
            state: "completed",
          });
          expect((yield* reviewing()).state).toBe("in_review");
          const before = activity();
          expect(settled()).toEqual({
            polled: [11, 12, 13, 21],
            states: [{ state: "completed" }, { state: "in_review" }],
          });
          expect(yield* polled).toEqual([11, 12, 13, 21]);
          expect(activity()).toBe(before);
        }),
    );

    it.effect(
      `a merge that promotes another Session's pull request into the poll puts its task in review in the same transaction (${order[0]} merges)`,
      () =>
        Effect.gen(function* () {
          const { link, merged, observe, reviewing, settled, watch } =
            yield* sharing(order);
          yield* watch((yield* link(13, "session_01")).linkId);
          expect((yield* reviewing()).state).toBe("claimed");
          yield* observe(merged.linkId, "merged");
          expect((yield* reviewing()).state).toBe("in_review");
          expect(settled()).toEqual({
            polled: [11, 12, 13, 21],
            states: [{ state: "completed" }, { state: "in_review" }],
          });
        }),
    );
  });
});

/** Copies the row `where` picks once for each n from 1 to `count`, with `swap` giving each changed column's SQL over n; a `sequence` column counts on from the table's last. */
const cloneRow = (
  database: DatabaseSync,
  table: string,
  copy: {
    readonly count: number;
    readonly swap: readonly (readonly [string, string])[];
    readonly where: string;
  },
): void => {
  const columns = database
    .prepare("SELECT name FROM pragma_table_info(?)")
    .all(table)
    .map(({ name }) => String(name));
  const swap = new Map([
    ["sequence", `(SELECT max(sequence) FROM ${table}) + n`],
    ...copy.swap,
  ]);
  const values = columns.map((column) => swap.get(column) ?? column);
  database
    .prepare(
      `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < ?)
       INSERT INTO ${table}(${columns.join(", ")})
       SELECT ${values.join(", ")} FROM ${table}, seq WHERE ${copy.where}`,
    )
    .run(copy.count);
};

/**
 * A second connection to the same file, on its own thread, that takes the
 * writer once `flag` reads 2, waiting at most the Node's busy timeout, and
 * reports `ok` or SQLite's error.
 */
const CONTENDER = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const flag = new Int32Array(workerData.flag);
const database = new DatabaseSync(workerData.path);
database.exec("PRAGMA busy_timeout = " + String(workerData.busyTimeoutMs));
Atomics.store(flag, 0, 1);
Atomics.notify(flag, 0);
Atomics.wait(flag, 0, 1);
try {
  database.exec("BEGIN IMMEDIATE");
  database.exec("COMMIT");
  parentPort.postMessage("ok");
} catch (error) {
  parentPort.postMessage(String(error.message));
}
database.close();
`;

const HOLDERS = 1024;

describe("a steady poll stays bounded as delegated Sessions grow", () => {
  it.effect(
    `ranks the poll once with ${String(HOLDERS)} delegated Sessions, and another writer gets in within the busy timeout`,
    () =>
      Effect.gen(function* () {
        const { activity, database, link, polled, task } = yield* delegated;
        yield* link(7);
        const sessions = "printf('session_s%04d', n)";
        cloneRow(database, "sessions", {
          count: HOLDERS - 1,
          swap: [["session_id", sessions]],
          where: "session_id = 'session_d1'",
        });
        cloneRow(database, "board_threads", {
          count: HOLDERS - 1,
          swap: [["thread_id", "printf('%s_%04d', thread_id, n)"]],
          where: `thread_id = '${task.id}'`,
        });
        cloneRow(database, "board_tasks", {
          count: HOLDERS - 1,
          swap: [
            ["claim_token_digest", "printf('%064x', n)"],
            ["claimant_session_id", sessions],
            ["state", "'claimed'"],
            ["thread_id", "printf('%s_%04d', thread_id, n)"],
          ],
          where: `thread_id = '${task.id}'`,
        });
        cloneRow(database, "pr_links", {
          count: HOLDERS - 1,
          swap: [
            ["link_id", "printf('%s_%04d', link_id, n)"],
            ["number", "1000 + n"],
            ["session_id", sessions],
          ],
          where: "number = 7",
        });
        expect(yield* polled).toEqual([7, 1001, 1002, 1003]);
        const settledActivity = activity();
        const [path] = database
          .prepare("SELECT file FROM pragma_database_list WHERE name = 'main'")
          .all()
          .map(({ file }) => String(file));
        const flag = new Int32Array(new SharedArrayBuffer(4));
        const contender = new Worker(CONTENDER, {
          eval: true,
          workerData: {
            busyTimeoutMs: sqlitePolicy.busyTimeoutMs,
            flag: flag.buffer,
            path,
          },
        });
        const answer = Effect.callback<string>((resume) => {
          contender.once("message", (message) => {
            resume(Effect.succeed(String(message)));
          });
        });
        Atomics.wait(flag, 0, 0, 10_000);
        const prepare = vi.spyOn(database, "prepare");
        const links = inImmediateTransaction(database, () => {
          Atomics.store(flag, 0, 2);
          Atomics.notify(flag, 0);
          return reconcileBoardOf(database, { at: AT });
        });
        const rankings = prepare.mock.calls.filter(([sql]) =>
          sql.includes("row_number()"),
        ).length;
        prepare.mockRestore();
        expect(yield* answer).toBe("ok");
        yield* Effect.promise(() => contender.terminate());
        expect(links.map(({ link: polledLink }) => polledLink.number)).toEqual([
          7, 1001, 1002, 1003,
        ]);
        expect(rankings).toBe(1);
        expect(activity()).toBe(settledActivity);
      }),
    30_000,
  );
});
