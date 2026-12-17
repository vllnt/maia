import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect } from "vitest";

import {
  confirmDelegation,
  delegateServices,
  delegateSessions,
  delegateTask,
  previewDelegation,
  sessionExists,
} from "../testing/delegate.js";
import {
  AGENT,
  codeOf,
  expectMethod,
  OPERATOR,
  send,
  sessionCaller,
} from "../testing/store.js";
import { claimTask, createTask, showTask } from "../testing/task.js";
import { closeOpened, command, setup } from "../testing/thread.js";

afterEach(closeOpened);

const shown = (store: ReturnType<typeof setup>["store"], taskId: string) =>
  Effect.map(
    send(store, OPERATOR, {
      method: "board.task.show",
      parameters: { taskId },
    }),
    (result) => expectMethod(result, "board.task.show"),
  );

describe("a person's delegation of a task to a new Session", () => {
  it.effect(
    "previews a task whose checklist lines hold invisible or bidirectional characters",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const services = delegateServices(
          store,
          delegateSessions(database).sessions,
        );
        const task = yield* createTask(store, {
          text: "Clean title\n- [ ] check \u202Eitem\n- [ ] \u200B",
        });
        const preview = yield* previewDelegation(services, task);
        expect(preview.goal.dod).toEqual([{ text: "check item" }]);
      }),
  );

  it.effect(
    "creates the Session with the task's goal, then claims the task for it with a link and an activity entry",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const { created, sessions } = delegateSessions(database);
        const services = delegateServices(store, sessions);
        const task = yield* createTask(store, {
          text: "Fix the login.\n- [ ] Tests pass",
        });
        const preview = yield* previewDelegation(services, task);
        expect(preview).toMatchObject({
          claimBinding: "session",
          goal: { dod: [{ text: "Tests pass" }] },
          workspaceId: task.workspaceId,
        });
        const confirmed = yield* confirmDelegation(services, preview);
        expect(confirmed).toMatchObject({
          delivery: "new",
          method: "board.task.delegate.confirm",
          sessionId: "session_d1",
          task: {
            claim: {
              binding: "session",
              claimant: { kind: "session", sessionId: "session_d1" },
            },
            revision: String(Number(task.revision) + 1),
            state: "claimed",
          },
        });
        expect(created).toEqual([
          expect.objectContaining({
            commandId: `${preview.commandId}.session`,
            goal: preview.goal,
            labels: { task: task.id },
            role: "worker",
            workspaceId: task.workspaceId,
          }),
        ]);
        const thread = yield* shown(store, task.id);
        expect(thread.activity.at(-1)).toMatchObject({
          kind: "delegated",
          origin: "maia",
        });
        expect(thread.messages.at(-1)?.links).toEqual([
          { kind: "session", target: "session_d1" },
        ]);
        yield* TestClock.adjust("1 minute");
        const replayed = yield* confirmDelegation(services, preview);
        expect(replayed).toMatchObject({
          delivery: "duplicate",
          sessionId: "session_d1",
          task: { revision: confirmed.task.revision },
        });
        expect(created).toHaveLength(1);
      }),
  );

  it.effect(
    "creates no Session when the task moved after the preview, and leaves the winner's claim",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const task = yield* createTask(store);
        const { created, sessions } = delegateSessions(
          database,
          Effect.orDie(claimTask(store, task)),
        );
        const services = delegateServices(store, sessions);
        const preview = yield* previewDelegation(services, task);
        expect(yield* codeOf(confirmDelegation(services, preview))).toBe(
          "board_revision_conflict",
        );
        expect(created).toEqual([]);
        expect(sessionExists(database, "session_d1")).toBe(false);
        const held = yield* showTask(store, task.id);
        expect(held.claim?.binding).toBe("lease");
        expect(held.state).toBe("claimed");
      }),
  );

  it.effect(
    "refuses a Session, a changed confirmation and a task kept for an Agent before it creates any Session",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const { created, sessions } = delegateSessions(database);
        const services = delegateServices(store, sessions);
        const task = yield* createTask(store);
        expect(
          yield* codeOf(
            previewDelegation(services, task, {
              caller: sessionCaller("session_01"),
            }),
          ),
        ).toBe("role_denied");
        const preview = yield* previewDelegation(services, task);
        expect(
          yield* codeOf(
            confirmDelegation(services, preview, { proof: "p".repeat(43) }),
          ),
        ).toBe("storage_conflict");
        expect(
          yield* codeOf(
            confirmDelegation(services, preview, { executor: "codex" }),
          ),
        ).toBe("storage_conflict");
        const kept = expectMethod(
          yield* send(store, OPERATOR, {
            method: "board.task.assign",
            parameters: {
              assignee: AGENT,
              commandId: command(),
              expectedRevision: task.revision,
              taskId: task.id,
            },
          }),
          "board.task.assign",
        ).task;
        expect(yield* codeOf(previewDelegation(services, kept))).toBe(
          "board_task_assigned",
        );
        expect(created).toEqual([]);
      }),
  );

  it.effect(
    "turns control characters in the task's title into spaces and cuts it within a Session title's bound in UTF-16 units",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const { created, sessions } = delegateSessions(database);
        const services = delegateServices(store, sessions);
        const task = yield* createTask(store, {
          text: `Ship\tthe\u0007 ${"🚀".repeat(60)}`,
        });
        yield* delegateTask(services, task);
        const title = created[0]?.title ?? "";
        expect(title.startsWith("Ship the  🚀")).toBe(true);
        expect(title.length).toBeLessThanOrEqual(80);
        expect(title).not.toMatch(/\p{Cc}/u);
      }),
  );

  it.effect(
    "refuses a task whose fenced text passes a goal's byte limit as a limit, not as an executor mismatch",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const { created, sessions } = delegateSessions(database);
        const services = delegateServices(store, sessions);
        const task = yield* createTask(store);
        database
          .prepare("UPDATE board_messages SET body = ? WHERE message_id = ?")
          .run("&".repeat(30_000), task.id);
        database
          .prepare(
            "UPDATE board_tasks SET state = 'triage' WHERE thread_id = ?",
          )
          .run(task.id);
        expect(yield* codeOf(previewDelegation(services, task))).toBe(
          "board_limit_exceeded",
        );
        expect(created).toEqual([]);
      }),
  );

  it.effect("refuses to delegate a task a Session already holds", () =>
    Effect.gen(function* () {
      const { database, store } = setup();
      const { created, sessions } = delegateSessions(database);
      const services = delegateServices(store, sessions);
      const task = yield* createTask(store);
      const first = yield* delegateTask(services, task);
      expect(yield* codeOf(previewDelegation(services, first.task))).toBe(
        "board_state_conflict",
      );
      expect(created).toHaveLength(1);
    }),
  );
});
