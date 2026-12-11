import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { afterEach, describe, expect } from "vitest";

import {
  makeGithubDatabaseOperations,
  reconcileBoardOf,
} from "../../github/index.js";
import { makeGoalDatabaseOperations } from "../../goal/index.js";
import { makePreviewProofs } from "../../session/preview-proof/index.js";
import {
  delegateServices,
  delegateSessions,
  delegateTask,
} from "../testing/delegate.js";
import { AT, insertSession, sessionCaller } from "../testing/store.js";
import { claimTask, createTask, showTask } from "../testing/task.js";
import { closeOpened, setup } from "../testing/thread.js";

afterEach(closeOpened);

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
  const goal = (state: "done" | "failed") =>
    Effect.andThen(
      goals.executeGoalRequest(OPERATOR_ID, {
        method: "goal.set",
        parameters: {
          commandId: "command_set",
          sessionId: "session_d1",
          text: "Ship the slice.",
        },
      }),
      goals.executeGoalRequest(OPERATOR_ID, {
        method: "goal.transition",
        parameters: {
          commandId: `command_${state}`,
          expectedRevision: "1",
          sessionId: "session_d1",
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
        database
          .prepare(
            `INSERT INTO github_connections(connection_id, name, app_id,
              installation_id, state, revision, created_at, updated_at)
            VALUES ('githubconn_app', 'example-org', 1, 1, 'active', 1, ?, ?)`,
          )
          .run(AT, AT);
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
