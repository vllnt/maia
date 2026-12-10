import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { afterEach, describe, expect } from "vitest";

import { makeGithubDatabaseOperations } from "../../github/index.js";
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

import { applyBoardSignal, type BoardSignal } from "./signals.js";

afterEach(closeOpened);

const PR = "https://github.com/example/app/pull/7";

/** A store with one task the operator delegated to `session_d1`. */
const delegated = Effect.gen(function* () {
  const { database, store } = setup();
  const { sessions } = delegateSessions(database);
  const services = delegateServices(store, sessions);
  const task = yield* createTask(store);
  yield* delegateTask(services, task);
  const signal = (signal: BoardSignal, sessionId = "session_d1") => {
    applyBoardSignal(database, { at: AT, sessionId, signal });
  };
  const activity = () =>
    database
      .prepare(
        "SELECT count(*) AS n FROM board_task_activity WHERE task_id = ?",
      )
      .get(task.id)?.n;
  return {
    activity,
    database,
    services,
    show: () => showTask(store, task.id),
    signal,
    store,
    task,
  };
});

describe("the signals that move a delegated task", () => {
  it.effect(
    "a linked pull request puts the task in review once, and its merge completes it once",
    () =>
      Effect.gen(function* () {
        const { activity, show, signal, store, task } = yield* delegated;
        const dependent = yield* createTask(store, { needs: [task.id] });
        signal({ kind: "pull_request.linked", url: PR });
        expect(yield* show()).toMatchObject({ state: "in_review" });
        const inReview = activity();
        signal({ kind: "pull_request.linked", url: PR });
        expect(activity()).toBe(inReview);
        signal({
          key: "link_01:closed:abc",
          kind: "pull_request.merged",
          url: "https://github.com/example/app/pull/8",
        });
        expect((yield* show()).state).toBe("in_review");
        signal({
          key: "link_01:merged:abc",
          kind: "pull_request.merged",
          url: PR,
        });
        const done = yield* show();
        expect(done).toMatchObject({ result: `pr:${PR}`, state: "completed" });
        expect(done.claim).toBeUndefined();
        expect((yield* showTask(store, dependent.id)).state).toBe("ready");
        const completed = activity();
        signal({
          key: "link_01:merged:abc",
          kind: "pull_request.merged",
          url: PR,
        });
        expect(activity()).toBe(completed);
      }),
  );

  it.effect(
    "a closed pull request returns the task to its live Session, or blocks it once the Session ended",
    () =>
      Effect.gen(function* () {
        const { database, show, signal, task } = yield* delegated;
        signal({ kind: "pull_request.linked", url: PR });
        signal({
          key: "link_01:closed:a",
          kind: "pull_request.closed",
          url: PR,
        });
        expect((yield* show()).state).toBe("claimed");
        signal({ kind: "pull_request.linked", url: `${PR}0` });
        database
          .prepare(
            "UPDATE board_tasks SET claimant_session_ended = 1 WHERE thread_id = ?",
          )
          .run(task.id);
        signal({
          key: "link_02:closed:b",
          kind: "pull_request.closed",
          url: `${PR}0`,
        });
        const blocked = yield* show();
        expect(blocked.state).toBe("blocked");
        expect(blocked.claim).toBeUndefined();
      }),
  );

  it.effect(
    "a done goal completes a claimed task but not one in review, and a failed goal blocks it",
    () =>
      Effect.gen(function* () {
        const first = yield* delegated;
        first.signal({ kind: "pull_request.linked", url: PR });
        first.signal({
          key: "session_d1:3",
          kind: "goal.done",
          result: "Done.",
        });
        expect((yield* first.show()).state).toBe("in_review");
        first.signal({ key: "session_d1:4", kind: "goal.blocked" });
        expect((yield* first.show()).state).toBe("blocked");
        const second = yield* delegated;
        second.signal({
          key: "session_d1:3",
          kind: "goal.done",
          result: "Done.",
        });
        expect(yield* second.show()).toMatchObject({
          result: "Done.",
          state: "completed",
        });
      }),
  );

  it.effect("leaves a task a Session holds by lease alone", () =>
    Effect.gen(function* () {
      const { database, store } = setup();
      insertSession(database, "session_01");
      const task = yield* createTask(store);
      yield* claimTask(store, task, { caller: sessionCaller("session_01") });
      applyBoardSignal(database, {
        at: AT,
        sessionId: "session_01",
        signal: { key: "session_01:2", kind: "goal.blocked" },
      });
      expect((yield* showTask(store, task.id)).state).toBe("claimed");
    }),
  );
});

/** The Node operator the GitHub and goal operations act for. */
const OPERATOR_ID = "actor_local_user";

describe("the GitHub and goal operations signal a delegated task", () => {
  it.effect(
    "a link puts the task in review, and the watcher's merge completes it once",
    () =>
      Effect.gen(function* () {
        const { activity, database, show } = yield* delegated;
        let next = 0;
        const github = makeGithubDatabaseOperations({
          database,
          makeId: Effect.sync(() => String(++next).padStart(4, "0")),
          semaphore: yield* Semaphore.make(1),
        });
        yield* github.executeGithubRequest(OPERATOR_ID, {
          method: "pr.link",
          parameters: {
            commandId: "command_link",
            number: 7,
            repository: "example/app",
            sessionId: "session_d1",
          },
        });
        expect((yield* show()).state).toBe("in_review");
        const linkId = String(
          database.prepare("SELECT link_id AS id FROM pr_links").get()?.id,
        );
        const merged = {
          current: [{ key: `merged:${"a".repeat(40)}`, kind: "merged" }],
          wakes: [],
        } as const;
        const link = { linkId, sessionId: "session_d1" };
        yield* github.recordPrWakes(link, merged);
        expect(yield* show()).toMatchObject({
          result: `pr:${PR}`,
          state: "completed",
        });
        const settled = activity();
        yield* github.recordPrWakes(link, merged);
        expect(activity()).toBe(settled);
      }),
  );

  it.effect(
    "a done goal completes the task, and a failed goal blocks another Session's task",
    () =>
      Effect.gen(function* () {
        const { database, services, show, store } = yield* delegated;
        const other = yield* createTask(store);
        yield* delegateTask(services, other);
        const goals = makeGoalDatabaseOperations({
          database,
          previewProofs: makePreviewProofs(),
          semaphore: yield* Semaphore.make(1),
        });
        const finish = (sessionId: string, state: "done" | "failed") =>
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
        yield* finish("session_d1", "done");
        expect(yield* show()).toMatchObject({
          result: "goal done",
          state: "completed",
        });
        yield* finish("session_d2", "failed");
        expect((yield* showTask(store, other.id)).state).toBe("blocked");
      }),
  );
});
