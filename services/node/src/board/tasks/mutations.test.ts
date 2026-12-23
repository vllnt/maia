import { it } from "@effect/vitest";
import type { BoardTask, BoardTaskPriority } from "@maiaos/protocol";
import { Duration, Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect } from "vitest";

import type { BoardCaller } from "../contract/index.js";
import type { BoardStore } from "../store/index.js";
import {
  boardDatabase,
  boardStore,
  claimResult,
  codeOf,
  expectMethod,
  insertSession,
  OPERATOR,
  send,
  sessionCaller,
  WORKSPACE,
} from "../testing/store.js";

/**
 * The Task model (TASK-MODEL-1): intake and review states, priority, a
 * person assignee, a claim bound to its Session, a person's update and the
 * activity entry every change writes and none rewrites.
 */

const opened: (() => void)[] = [];
afterEach(() => {
  opened.splice(0).forEach((close) => {
    close();
  });
});

const setup = () => {
  const fixture = boardDatabase();
  opened.push(fixture.close);
  return { ...fixture, store: boardStore(fixture.database, "m") };
};

let commands = 0;
const command = (): string => {
  commands += 1;
  return `model_command_${String(commands)}`;
};

const PERSON: BoardCaller = {
  actorId: "actor_person_02",
  principal: { id: "actor_person_02", kind: "person" },
};

const create = (
  store: BoardStore,
  input: {
    readonly caller?: BoardCaller;
    readonly priority?: BoardTaskPriority;
    readonly text?: string;
    readonly triage?: true;
  } = {},
) =>
  Effect.map(
    send(store, input.caller ?? OPERATOR, {
      method: "board.task.create",
      parameters: {
        commandId: command(),
        path: "dev",
        ...(input.priority === undefined ? {} : { priority: input.priority }),
        text: input.text ?? "Fix the login.",
        ...(input.triage === undefined ? {} : { triage: input.triage }),
        workspaceId: WORKSPACE,
      },
    }),
    (result) => expectMethod(result, "board.task.create").task,
  );

const claimNext = (store: BoardStore, caller: BoardCaller = OPERATOR) =>
  Effect.map(
    send(store, caller, {
      method: "board.task.claim",
      parameters: { commandId: command(), path: "dev", workspaceId: WORKSPACE },
    }),
    claimResult,
  );

const claimById = (
  store: BoardStore,
  task: Pick<BoardTask, "id" | "revision">,
  {
    binding,
    caller = OPERATOR,
  }: { readonly binding?: "session"; readonly caller?: BoardCaller } = {},
) =>
  Effect.map(
    store.mutate(
      caller,
      {
        method: "board.task.claim",
        parameters: {
          commandId: command(),
          expectedRevision: task.revision,
          taskId: task.id,
        },
      },
      binding,
    ),
    claimResult,
  );

type Update = Omit<
  Extract<
    Parameters<BoardStore["mutate"]>[1],
    { readonly method: "board.task.update" }
  >["parameters"],
  "commandId" | "expectedRevision" | "taskId"
>;

const updateAs = (
  store: BoardStore,
  task: Pick<BoardTask, "id" | "revision">,
  {
    caller = OPERATOR,
    commandId = command(),
    ...change
  }: Update & { readonly caller?: BoardCaller; readonly commandId?: string },
) =>
  Effect.map(
    send(store, caller, {
      method: "board.task.update",
      parameters: {
        commandId,
        expectedRevision: task.revision,
        taskId: task.id,
        ...change,
      },
    }),
    (result) => expectMethod(result, "board.task.update"),
  );

const show = (store: BoardStore, taskId: string) =>
  Effect.map(
    send(store, OPERATOR, {
      method: "board.task.show",
      parameters: { taskId },
    }),
    (result) => expectMethod(result, "board.task.show"),
  );

describe("board task triage and update", () => {
  it.effect(
    "files into triage, which no ready claim takes, and an accept moves it to the backlog",
    () =>
      Effect.gen(function* () {
        const { store } = setup();
        const intake = yield* create(store, { triage: true });
        expect(intake).toMatchObject({ priority: "normal", state: "triage" });
        expect(yield* codeOf(claimNext(store))).toBe("board_no_ready_task");
        const accepted = yield* updateAs(store, intake, { state: "accepted" });
        expect(accepted.task).toMatchObject({ revision: "2", state: "ready" });
        expect((yield* claimNext(store)).task.id).toBe(intake.id);
      }),
  );

  it.effect(
    "changes text, labels, path and priority under the revision, once per command id, with a receipt",
    () =>
      Effect.gen(function* () {
        const { store } = setup();
        const task = yield* create(store);
        const change = {
          labels: [{ key: "area", value: "auth" }],
          path: "dev/auth",
          priority: "high" as const,
          text: "Fix the login flow.\nKeep sessions.",
        };
        const first = yield* updateAs(store, task, {
          ...change,
          commandId: "update_once",
        });
        expect(first.task).toMatchObject({
          ...change,
          revision: "2",
          title: "Fix the login flow.",
        });
        expect(first.receipt).toMatchObject({
          aggregateRevision: "2",
          method: "board.task.update",
        });
        const replay = yield* updateAs(store, task, {
          ...change,
          commandId: "update_once",
        });
        expect(replay.delivery).toBe("duplicate");
        expect(replay.receipt).toEqual(first.receipt);
        expect(
          yield* codeOf(
            updateAs(store, task, {
              commandId: "update_once",
              priority: "low",
            }),
          ),
        ).toBe("storage_conflict");
        expect(yield* codeOf(updateAs(store, task, { priority: "low" }))).toBe(
          "board_revision_conflict",
        );
        const shown = yield* show(store, task.id);
        expect(shown.messages[0]?.text).toBe(change.text);
        expect(
          shown.activity.map(({ fields, kind }) => ({ fields, kind })),
        ).toEqual([
          { fields: undefined, kind: "created" },
          { fields: ["labels", "path", "priority", "text"], kind: "updated" },
        ]);
      }),
  );

  it.effect(
    "replays a create and an update after later updates with the current text and its title",
    () =>
      Effect.gen(function* () {
        const { store } = setup();
        const createRequest = {
          method: "board.task.create",
          parameters: {
            commandId: "create_once",
            path: "dev",
            text: "A",
            workspaceId: WORKSPACE,
          },
        } as const;
        const task = expectMethod(
          yield* send(store, OPERATOR, createRequest),
          "board.task.create",
        ).task;
        const second = yield* updateAs(store, task, {
          commandId: "update_b",
          text: "B\nmore",
        });
        yield* updateAs(store, second.task, {
          commandId: "update_c",
          text: "C",
        });
        const current = { text: "C", title: "C" };
        const created = expectMethod(
          yield* send(store, OPERATOR, createRequest),
          "board.task.create",
        );
        expect(created.delivery).toBe("duplicate");
        expect(created.task).toMatchObject({ ...current, revision: "1" });
        const updated = yield* updateAs(store, task, {
          commandId: "update_b",
          text: "B\nmore",
        });
        expect(updated.delivery).toBe("duplicate");
        expect(updated.task).toMatchObject({ ...current, revision: "2" });
      }),
  );

  it.effect(
    "refuses a Session's update and its priority, and a move from the wrong state",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        insertSession(database, "session_01");
        const worker = sessionCaller("session_01");
        const task = yield* create(store);
        expect(
          yield* codeOf(
            updateAs(store, task, { caller: worker, priority: "low" }),
          ),
        ).toBe("role_denied");
        expect(
          yield* codeOf(create(store, { caller: worker, priority: "urgent" })),
        ).toBe("role_denied");
        expect(
          yield* create(store, { caller: worker, triage: true }),
        ).toMatchObject({ priority: "normal", state: "triage" });
        expect(
          yield* codeOf(updateAs(store, task, { state: "in_review" })),
        ).toBe("board_state_conflict");
        expect(
          yield* codeOf(updateAs(store, task, { state: "accepted" })),
        ).toBe("board_state_conflict");
      }),
  );
});

describe("board task priority and assignees", () => {
  it.effect("takes the highest priority first, then the oldest", () =>
    Effect.gen(function* () {
      const { store } = setup();
      const order: readonly BoardTaskPriority[] = [
        "normal",
        "low",
        "urgent",
        "high",
        "urgent",
      ];
      const tasks = yield* Effect.forEach(order, (priority) =>
        create(store, { priority }),
      );
      const taken = yield* Effect.forEach(tasks, () =>
        Effect.map(claimNext(store), (claimed) => claimed.task.id),
      );
      const byId = (index: number) => tasks[index]?.id;
      expect(taken).toEqual([byId(2), byId(4), byId(3), byId(0), byId(1)]);
    }),
  );

  it.effect(
    "keeps a person's task out of every ready claim and lets only that person claim it",
    () =>
      Effect.gen(function* () {
        const { store } = setup();
        const task = yield* create(store);
        const assigned = expectMethod(
          yield* send(store, OPERATOR, {
            method: "board.task.assign",
            parameters: {
              commandId: command(),
              expectedRevision: task.revision,
              personAssignee: PERSON.principal.id,
              taskId: task.id,
            },
          }),
          "board.task.assign",
        ).task;
        expect(assigned).toMatchObject({ personAssignee: "actor_person_02" });
        expect(assigned.assignee).toBeUndefined();
        expect(yield* codeOf(claimNext(store, PERSON))).toBe(
          "board_no_ready_task",
        );
        expect(yield* codeOf(claimById(store, assigned))).toBe(
          "board_task_assigned",
        );
        expect(
          (yield* claimById(store, assigned, { caller: PERSON })).task.state,
        ).toBe("claimed");
      }),
  );
});

describe("board task review and Session-bound claims", () => {
  it.effect(
    "moves a held task to review and back, out of every ready claim, and completes it from review",
    () =>
      Effect.gen(function* () {
        const { store } = setup();
        const task = yield* create(store);
        const { claimToken, task: held } = yield* claimById(store, task);
        const review = yield* updateAs(store, held, { state: "in_review" });
        expect(review.task.state).toBe("in_review");
        expect(review.task.claim?.claimant).toEqual(OPERATOR.principal);
        const back = yield* updateAs(store, review.task, { state: "claimed" });
        expect(back.task.state).toBe("claimed");
        const again = yield* updateAs(store, back.task, { state: "in_review" });
        yield* TestClock.adjust(Duration.hours(2));
        expect((yield* show(store, task.id)).task.state).toBe("in_review");
        expect(yield* codeOf(claimNext(store))).toBe("board_no_ready_task");
        const done = expectMethod(
          yield* send(store, OPERATOR, {
            method: "board.task.complete",
            parameters: {
              claimToken,
              commandId: command(),
              expectedRevision: again.task.revision,
              taskId: task.id,
            },
          }),
          "board.task.complete",
        );
        expect(done.task.state).toBe("completed");
      }),
  );

  it.effect(
    "gives a lease claim back from review a fresh lease when its lease ended during review",
    () =>
      Effect.gen(function* () {
        const { store } = setup();
        const task = yield* create(store);
        const { task: held } = yield* claimById(store, task);
        const review = yield* updateAs(store, held, { state: "in_review" });
        yield* TestClock.adjust(Duration.hours(2));
        const back = yield* updateAs(store, review.task, { state: "claimed" });
        expect(back.task.state).toBe("claimed");
        expect(
          Date.parse(back.task.claim?.leaseExpiresAt ?? "") -
            Date.parse(held.claim?.leaseExpiresAt ?? ""),
        ).toBe(Duration.toMillis(Duration.hours(2)));
        expect((yield* show(store, task.id)).task.state).toBe("claimed");
      }),
  );

  it.effect(
    "ends a lease claim in review when its Session ends: blocked, logged and its token refused",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        insertSession(database, "session_01");
        const worker = sessionCaller("session_01");
        const task = yield* create(store);
        const { claimToken, task: held } = yield* claimById(store, task, {
          caller: worker,
        });
        expect(held.claim).toMatchObject({ binding: "lease" });
        const review = yield* updateAs(store, held, { state: "in_review" });
        database
          .prepare(
            "UPDATE sessions SET state = 'stopped', revision = 2, updated_at = ? WHERE session_id = ?",
          )
          .run("2026-12-10T11:00:00.000Z", "session_01");
        const blocked = yield* show(store, task.id);
        expect(blocked.task.state).toBe("blocked");
        expect(blocked.activity.at(-1)).toMatchObject({
          kind: "session.ended",
          origin: "node",
        });
        expect(
          yield* codeOf(
            send(store, worker, {
              method: "board.task.complete",
              parameters: {
                claimToken,
                commandId: command(),
                expectedRevision: review.task.revision,
                taskId: task.id,
              },
            }),
          ),
        ).toBe("claim_lost");
        expect(
          yield* codeOf(updateAs(store, review.task, { state: "claimed" })),
        ).toBe("board_state_conflict");
      }),
  );

  it.effect(
    "holds a Session claim with no lease past any lease, and reads it blocked for a person when the Session ends",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        insertSession(database, "session_01");
        const worker = sessionCaller("session_01");
        const task = yield* create(store);
        expect(
          yield* codeOf(claimById(store, task, { binding: "session" })),
        ).toBe("role_denied");
        const claimed = yield* claimById(store, task, {
          binding: "session",
          caller: worker,
        });
        expect(claimed.task.claim).toMatchObject({ binding: "session" });
        expect(claimed.task.claim?.leaseExpiresAt).toBeUndefined();
        yield* TestClock.adjust(Duration.hours(2));
        expect((yield* show(store, task.id)).task.state).toBe("claimed");
        database
          .prepare(
            "UPDATE sessions SET state = 'stopped', revision = 2, updated_at = ? WHERE session_id = ?",
          )
          .run("2026-12-10T11:00:00.000Z", "session_01");
        const blocked = yield* show(store, task.id);
        expect(blocked.task.state).toBe("blocked");
        expect(blocked.task.claim).toBeUndefined();
        expect(blocked.activity.at(-1)).toMatchObject({
          actor: { kind: "session", sessionId: "session_01" },
          at: "2026-12-10T11:00:00.000Z",
          kind: "session.ended",
          origin: "node",
        });
        expect(yield* codeOf(claimNext(store))).toBe("board_no_ready_task");
        const accepted = yield* updateAs(store, blocked.task, {
          state: "accepted",
        });
        expect(accepted.task).toMatchObject({ state: "ready" });
        expect(accepted.task.claim).toBeUndefined();
      }),
  );

  it.effect("lapses a lease claim to ready, as before, with no activity", () =>
    Effect.gen(function* () {
      const { store } = setup();
      const task = yield* create(store);
      const claimed = yield* claimById(store, task);
      expect(claimed.task.claim).toMatchObject({ binding: "lease" });
      yield* TestClock.adjust(Duration.hours(2));
      const lapsed = yield* show(store, task.id);
      expect(lapsed.task.state).toBe("ready");
      expect(lapsed.activity.map(({ kind }) => kind)).toEqual([
        "created",
        "claimed",
      ]);
    }),
  );
});

describe("board task activity", () => {
  it.effect(
    "shows a synced account's entry as an external actor that never acts",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const task = yield* create(store);
        database
          .prepare(
            `INSERT INTO board_task_activity(task_id, revision, actor, origin, kind, fields, command_id, at)
             VALUES (?, 1, ?, 'sync', 'updated', '["text"]', 'sync_01', ?)`,
          )
          .run(
            task.id,
            JSON.stringify({
              kind: "external",
              login: "octo",
              provider: "github",
            }),
            "2026-12-10T12:00:00.000Z",
          );
        const shown = yield* show(store, task.id);
        expect(shown.activity.at(-1)).toEqual({
          actor: { kind: "external", login: "octo", provider: "github" },
          at: "2026-12-10T12:00:00.000Z",
          fields: ["text"],
          kind: "updated",
          origin: "sync",
          revision: "1",
        });
        expect(() =>
          database.prepare("DELETE FROM board_task_activity").run(),
        ).toThrow(/append-only/u);
      }),
  );
});
